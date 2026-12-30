import markdownit from "markdown-it";
import type { LeftOutColumns } from "../../application/formats/import-formats.ts";
import type { RowMedia } from "./markdown-media.ts";
import { MEDIA_LINES_META_RE, takeRowMedia } from "./markdown-media.ts";
import { audioColumn, leftOutColumns, namedPair, visualColumn } from "./script-column.ts";

export interface MarkdownTableRow {
  readonly media?: readonly RowMedia[];
  readonly visualText: string;
  readonly audioText: string;
  readonly statusText: string;
}

interface ColumnIndices {
  readonly visualIdx: number;
  readonly audioIdx: number;
}

const VISUAL_HEADER_RE = /^(visual|video|scene|shot|b-?roll|image|screen)s?$/i;
const AUDIO_HEADER_RE = /^(audio|vo|voiceover|voice-over|narration|dialogue|script)s?$/i;

export const MD_EXPORT_TAIL_RE = /^\s*##\s+(Production breakdown|B-roll shot list|Comments)\s*$/;
export const MD_DATA_NOTE = "<!-- splitpage: everything below is Splitpage's own record of this " +
  "script. Edit the text above freely; leave this block alone. -->";
const MD_EXPORT_TABLE_HEADER = "#|start|status|visual|audio|read";
const MD_OWN_TABLE_HEADERS: readonly string[] = Object.freeze(["#|visual|audio|status", MD_EXPORT_TABLE_HEADER]);
const MD_SECTION_HEADING_RE = /^## (?:\\[\\`*_[\]<>#|]|[^\\`*_[\]<>#|])+ · (?:[1-9]\d*:)?[0-5]?\d:[0-5]\d$/;

export function isStackedSectionHeading(lines: readonly string[], at: number): boolean {
  return MD_SECTION_HEADING_RE.test(lines[at] ?? "") && lines[at - 1] === "" && lines[at + 1] === "" &&
    /^### (?:Scene|Beat) (?:[A-Z]+\.)?\d+ · (?:[1-9]\d*:)?[0-5]\d:[0-5]\d$/.test(lines[at + 2] ?? "");
}

export function columnIndicesFromHeader(header: readonly string[], body: readonly (readonly string[])[] = []): ColumnIndices {
  const cells = (column: number) => body.map(row => row[column] ?? "");
  let visualIdx = visualColumn(header, c => VISUAL_HEADER_RE.test(c.trim()), cells);
  let audioIdx = audioColumn(header, c => AUDIO_HEADER_RE.test(c.trim()), cells);
  const pair = namedPair(header, visualIdx, audioIdx, cells);
  if (pair) return { visualIdx: pair[0], audioIdx: pair[1] };
  if (visualIdx !== -1 && audioIdx === -1) audioIdx = visualIdx === 0 ? 1 : 0;
  else if (audioIdx !== -1 && visualIdx === -1) visualIdx = audioIdx === 0 ? 1 : 0;
  return { visualIdx: visualIdx, audioIdx: audioIdx };
}

export function tableColumns(header: readonly string[], body: readonly (readonly string[])[]): ColumnIndices & { readonly startIdx: 0 | 1 } {
  const named = columnIndicesFromHeader(header, body);
  return named.visualIdx === -1 ? { visualIdx: 0, audioIdx: 1, startIdx: 0 } : { ...named, startIdx: 1 };
}

function splitTableRowCells(line: string): string[] {
  const trimmed = line.replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === "\\" && trimmed[i + 1] === "|") { current += "|"; i++; continue; }
    if (trimmed[i] === "|") { cells.push(current.trim()); current = ""; continue; }
    current += trimmed[i];
  }
  cells.push(current.trim());
  return cells;
}

function isTableDivider(cells: readonly string[]): boolean {
  return cells.every(c => /^:?-{2,}:?$/.test(c) || c === "");
}

export function isMarkdownTableDivider(line: string | undefined): boolean {
  return !!line && line.includes("|") && line.includes("-") && isTableDivider(splitTableRowCells(line));
}

export function markdownExportScript(text: unknown): string {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  let sawHeader = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!sawHeader) {
      sawHeader = line.indexOf("|") !== -1 &&
        MD_OWN_TABLE_HEADERS.indexOf(splitTableRowCells(line.trim()).join("|").toLowerCase()) !== -1;
    } else if (MD_EXPORT_TAIL_RE.test(line)) {
      return lines.slice(0, i).join("\n");
    }
  }
  return text as string;
}

export function parseMarkdownTable(text: unknown, opts?: { readonly keepEmpty?: boolean; readonly leftOut?: LeftOutColumns | undefined } | null): MarkdownTableRow[] {
  const keepEmpty = !!(opts && opts.keepEmpty);
  const script = markdownExportScript(text).replace(/\r\n/g, "\n");
  const withoutTitle = script.replace(/^# [^\n]*\n[ \t]*\n/, "");
  const lines = withoutTitle.split("\n").map(function (l) { return l.trim(); }).filter(Boolean);
  const rows: string[][] = [];
  let hasDivider = false;
  lines.forEach(function (line, at) {
    if (MD_SECTION_HEADING_RE.test(line) && MD_OWN_TABLE_HEADERS.includes(splitTableRowCells(lines[at + 1] ?? "").join("|").toLowerCase())) return;
    if (line.indexOf("|") === -1) return;
    const cells = splitTableRowCells(line);
    if (isTableDivider(cells)) return;
    const next = lines[at + 1];
    if (!rows.length) hasDivider = isMarkdownTableDivider(next);
    rows.push(cells);
  });
  const first = rows[0];
  if (!first) return [];
  const rawHeader = first.map(function (c) { return c.toLowerCase(); });
  const parser = hasDivider ? markdownit({ html: true }) : null;
  const titles = parser ? first.map(c => (parser.parseInline(c, {})[0]?.children ?? [])
    .filter(token => token.type === "text" || token.type === "code_inline")
    .map(token => token.content).join("").trimEnd()) : first;
  const header = parser ? titles.map(c => c.replace(/:$/, "").toLowerCase()) : rawHeader;
  const { visualIdx, audioIdx, startIdx } = tableColumns(header, rows.slice(1));
  const statusIdx = startIdx ? header.findIndex(function (c) { return c.trim() === "status"; }) : -1;
  const out: MarkdownTableRow[] = [];
  const layout = rawHeader.join("|");
  const exported = layout === MD_EXPORT_TABLE_HEADER;
  const listsMedia = exported && lines.slice(0, lines.findIndex(l => l.includes("|"))).some(l => MEDIA_LINES_META_RE.test(l));
  if (opts?.leftOut && (startIdx || hasDivider)) {
    const body = rows.slice(1).filter(row => row.join("|").toLowerCase() !== layout);
    const names = leftOutColumns(titles, c => c === visualIdx || c === audioIdx, c => body.map(row => row[c] ?? ""), MD_OWN_TABLE_HEADERS.includes(layout));
    if (names.length) opts.leftOut(names);
  }
  for (let i = startIdx; i < rows.length; i++) {
    const row = rows[i] ?? [];
    if (MD_OWN_TABLE_HEADERS.includes(layout) && row.map(c => c.toLowerCase()).join("|") === layout) continue;
    const v = row[visualIdx] || "", a = row[audioIdx] || "";
    if (!v && !a && !keepEmpty && !(exported && /^(?:[A-Z]+\.)?\d+$/.test(row[0] ?? ""))) continue;
    const taken = listsMedia ? takeRowMedia(v) : null;
    out.push({
      ...(taken?.media.length ? { media: taken.media } : {}),
      visualText: taken ? taken.visualText : v,
      audioText: a,
      statusText: statusIdx === -1 ? "" : (row[statusIdx] || "")
    });
  }
  return out;
}
