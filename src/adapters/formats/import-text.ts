type ParsedImportTextRow = ReturnType<typeof parseAlternatingLines>[number];
import type { LeftOutColumns } from "../../application/formats/import-formats.ts";
import { MD_DATA_NOTE, MD_EXPORT_TAIL_RE, columnIndicesFromHeader, isMarkdownTableDivider, isStackedSectionHeading, markdownExportScript, parseMarkdownTable } from "./markdown-table.ts";
import { leftOutColumns } from "./script-column.ts";
import { unescapeMarkdownBlocks } from "./markdown-blocks.ts";
import { MD_BEAT_MEDIA_RE, MD_VISUAL_LEAD_RE, signedAsStackedCommonMark, signedAsTableCommonMark } from "./stacked-markdown.ts";

function splitImportText(text: string, mode: string) {
  const normalized = String(text || "");
  if (mode === "paragraph") {
    const cells = spreadsheetColumn(normalized);
    if (cells) return cells;
  }
  const norm = normalized.trim();
  if (!norm) return [];
  let chunks;
  if (mode === "line") {
    chunks = norm.split(/\n/);
  } else if (mode === "sentence") {
    const flattened = norm.replace(/\n+/g, " ");
    chunks = [];
    let start = 0;
    for (const boundary of flattened.matchAll(/[.!?]["'’”)\]]*\s+/g)) {
      const end = boundary.index + boundary[0].length;
      chunks.push(flattened.slice(start, end));
      start = end;
    }
    chunks.push(flattened.slice(start));
  } else {
    chunks = norm.split(/\n\s*\n+/);
  }
  return chunks.map(function (c) { return c.trim(); }).filter(Boolean);
}

const VISUAL_LABEL_RE = /^\s*(visual|video|scene|shot|b-?roll|image|screen)\s*:\s*(.*)$/i;
const AUDIO_LABEL_RE = /^\s*(audio|vo|voiceover|voice-over|narration|dialogue|script)\s*:\s*(.*)$/i;

export function detectTwoColumnFormat(text: string) {
  const source = String(text || "").replace(/\r\n?/g, "\n");
  if (parseStackedMarkdownExport(source, false)) return "stacked";
  const norm = markdownExportScript(source);
  if (spreadsheetColumn(norm)) return null;
  const lines = norm.split("\n");
  const nonBlank = lines.filter(function (l) { return l.trim() !== ""; });
  if (nonBlank.length < 2) return null;

  const pipeLines = nonBlank.filter(function (l) { return l.indexOf("|") !== -1; });
  const ownTable = nonBlank.some(line => /^\|\s*#\s*\|\s*(?:Start\s*\|\s*Status\s*\|\s*)?Visual\s*\|\s*Audio\s*\|/i.test(line));
  const pipeTable = pipeLines.length >= 2 && pipeLines.length / nonBlank.length > 0.6;
  if (ownTable || (pipeTable && nonBlank[0]?.includes("|") && isMarkdownTableDivider(nonBlank[1]?.trim()))) return "table";
  const rows = norm.includes("\t") ? tabRows(norm) : [];
  const tabs = rows.filter(row => row.length > 1).length > rows.length * 0.6;
  const header = rows[0];
  if (tabs && namedGridWidth(header)) return "tab";
  if (pipeTable) return "table";
  if (tabs) return "tab";

  const hasVisualLabel = nonBlank.some(function (l) { return VISUAL_LABEL_RE.test(l); });
  const hasAudioLabel = nonBlank.some(function (l) { return AUDIO_LABEL_RE.test(l); });
  const firstIsLabel = VISUAL_LABEL_RE.test((nonBlank[0] as string)) || AUDIO_LABEL_RE.test((nonBlank[0] as string));
  if (hasVisualLabel && hasAudioLabel && firstIsLabel) return "labels";

  return null;
}

const MD_BEAT_HEADING_RE = /^###\s+(?:Scene|Beat)\s+(?:[A-Z]+\.)?\d+(\s+·\s+\d+(:\d\d)+)?\s*$/;
const MD_BEAT_META_RE = /^_\d+ (?:scenes?|beats?) · (est\. )?\S+ running time( · .*)?_$/;
const MD_BEAT_FACTS_RE = /^\*\*[^*]+\*\* · Read \d+(:\d\d)+(, set by hand)?$/;
const MD_MARKER_RE = /<sup>\d+<\/sup>/g;
const MARKER_BY_MARK = /[*~]<sup>\d+<\/sup>|<sup>\d+<\/sup>[*~]/;

function writtenTailAt(lines: readonly string[], at: number): boolean {
  return lines[at - 2] === "---" && lines[at - 1] === "" && lines[at + 1] === "" && (lines[at] as string).trim() === lines[at];
}

function parseStackedMarkdownExport(text: string, commonMark: boolean) {
  const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length && !(lines[i] as string).trim()) i++;
  if (i === lines.length || !/^#\s+\S/.test((lines[i] as string))) return null;
  for (i++; i < lines.length && !MD_BEAT_HEADING_RE.test((lines[i] as string).trim()); i++) {
    if (isStackedSectionHeading(lines, i)) { i++; continue; }
    if ((lines[i] as string).trim() && !MD_BEAT_META_RE.test((lines[i] as string).trim())) return null;
  }
  if (i === lines.length) return null;

  const beats: string[][] = [], timed: boolean[] = [];
  for (; i < lines.length; i++) {
    // why: the writer's tail follows a beat's closing rule; a typed "## Comments" line stays in its beat.
    if (MD_EXPORT_TAIL_RE.test((lines[i] as string)) && (!commonMark || writtenTailAt(lines, i))) break;
    if (MD_BEAT_HEADING_RE.test((lines[i] as string).trim())) {
      beats.push([]);
      timed.push((lines[i] as string).indexOf("·") !== -1);
    } else if (!(lines[i - 2] === "---" && isStackedSectionHeading(lines, i))) (beats[beats.length - 1] as string[]).push((lines[i] as string));
  }
  // why: only a file this writer signed and someone then edited holds its escapes for a reader that will not parse them.
  const exported = !commonMark && text.includes("<!-- CommonMark sha256:");
  return beats.map(function (sc, n) {
    const lineEnds = (s: string) => timed[n] ? s.replace(/ {2}\n/g, "\n") : s;
    function cellText(s: string) {
      s = s.replace(MD_MARKER_RE, "");
      return lineEnds(exported ? unescapeMarkdownBlocks(s) : s);
    }
    let end = sc.length;
    while (end > 0 && !(sc[end - 1] as string).trim()) end--;
    if (end > 0 && (sc[end - 1] as string).trim() === "---") end--;
    sc = sc.slice(0, end);
    let k = 0;
    while (k < sc.length && !(sc[k] as string).trim()) k++;
    if (k < sc.length && MD_BEAT_FACTS_RE.test((sc[k] as string).trim())) k++;
    while (k < sc.length && (!(sc[k] as string).trim() || MD_BEAT_MEDIA_RE.test((sc[k] as string).trim()))) k++;
    const visual = [];
    if (k < sc.length && MD_VISUAL_LEAD_RE.test((sc[k] as string))) {
      visual.push((sc[k] as string).replace(MD_VISUAL_LEAD_RE, ""));
      for (k++; k < sc.length && (sc[k] as string).trim(); k++) visual.push((sc[k] as string));
    }
    const audio = sc.slice(k).join("\n").trim();
    // why: the writer marks a blank Visual line with a lone "\"; a typed one is doubled.
    const seen = exported ? visual.map((line, at) => at ? line.replace(/^[ \t]*\\$/, "") : line) : visual;
    const row = {
      visualText: cellText(seen.join("\n")).trim(),
      audioText: /^(?:_\(blank scene\)_|_\(blank beat\)_)$/.test(audio) ? "" : cellText(audio)
    };
    if (!commonMark) return row;
    const marked = [visual.join("\n"), sc.slice(k).join("\n")].map(cell => lineEnds(cell.trim()));
    // why: a comment's number is dropped after parsing, so the marks on either side of it still pair.
    return { ...row, commonMark: true, ...(marked.some(cell => MARKER_BY_MARK.test(cell)) ? { marked } : {}) };
  });
}

function closingQuote(text: string, from: number): number {
  let end = text.indexOf('"', from + 1);
  while (end !== -1 && text[end + 1] === '"') end = text.indexOf('"', end + 2);
  return end;
}

function namedGridWidth(header: readonly string[] | undefined): number {
  return header && header.length > 1 && columnIndicesFromHeader(header).visualIdx !== -1 ? header.length : 0;
}

function quotedCellEnd(text: string, from: number, width: number, column: number, scriptWidth: number): number {
  const end = closingQuote(text, from);
  if (end === -1 || !/^[\t\n]?$/.test(text.charAt(end + 1))) return -1;
  const cell = text.slice(from + 1, end);
  if (width && cell.includes("\t") && !cell.includes("\n")) {
    const newline = text.indexOf("\n", end);
    if (column + text.slice(from, newline < 0 ? undefined : newline).split("\t").length <= width) return -1;
  }
  // why: rows can omit trailing fields, so joining dialogue across short rows can bring private Notes into Audio.
  if (cell.includes("\n") && cell.includes("\t")) {
    const columnsLeft = width - column;
    const lines = cell.split("\n");
    const scriptOnly = width > 2 && scriptWidth === 2 && lines.every((line, i) =>
      line.split("\t").length + (i === 0 ? column : 0) <= 2);
    if (columnsLeft <= 0 || (text[end + 1] === "\t") !== (columnsLeft > 1)) {
      return (!width || scriptOnly) && cell.includes('""') ? end : -1;
    }
    if (scriptOnly) return end;
    const separateRows = lines.every((line, index) => {
      const fields = line.split("\t").length;
      return index === lines.length - 1 ? fields === column + 1 : fields <= (index === 0 ? columnsLeft : width);
    });
    return separateRows ? -1 : end;
  }
  return cell.includes("\n") || cell.includes("\t") || cell.includes('""') ? end : -1;
}

function spreadsheetColumn(text: string): string[] | null {
  if (!/^"/m.test(text)) return null;
  const cells: string[] = [];
  let quotedBreak = false, escapedQuote = false, quotedTab = false;
  for (let at = 0; at < text.length;) {
    const quote = text[at] === '"' ? closingQuote(text, at) : -1;
    if (quote !== -1 && (quote === text.length - 1 || text[quote + 1] === "\n")) {
      const value = text.slice(at + 1, quote);
      const breaks = value.includes("\n"), escaped = value.includes('""'), tab = value.includes("\t");
      quotedBreak ||= breaks;
      escapedQuote ||= escaped;
      quotedTab ||= tab;
      cells.push(breaks || escaped || tab ? value.replace(/""/g, '"') : text.slice(at, quote + 1));
      at = quote + 2;
    } else {
      const next = text.indexOf("\n", at);
      const end = next === -1 ? text.length : next;
      const value = text.slice(at, end);
      if (value.includes("\t")) return null;
      cells.push(value.trim());
      at = end + 1;
    }
  }
  // why: quoted multiline prose is ambiguous unless the paste also has escaped quotes or a quoted tab.
  return quotedTab || quotedBreak && escapedQuote ? cells.filter(cell => cell.trim()) : null;
}

function tabRows(text: string): string[][] {
  const src = text.replace(/\r\n/g, "\n"), rows: string[][] = [], cellEnd = /[\t\n]|$/g;
  let row: string[] = [];
  let width = 0, scriptWidth = 0;
  for (let at = 0; at <= src.length;) {
    const quoted = src[at] === '"' ? quotedCellEnd(src, at, width, row.length, scriptWidth) : -1;
    cellEnd.lastIndex = quoted === -1 ? at : quoted + 1;
    const end = (cellEnd.exec(src) as RegExpExecArray).index;
    row.push(quoted === -1 ? src.slice(at, end) : src.slice(at + 1, quoted).replace(/""/g, '"'));
    if (src[end] !== "\t") {
      if (row.some(cell => cell.trim())) {
        if (!rows.length) {
          width = namedGridWidth(row);
          const { audioIdx, visualIdx } = columnIndicesFromHeader(row);
          scriptWidth = Math.max(audioIdx, visualIdx) + 1;
        }
        rows.push(row);
      }
      row = [];
    }
    at = end + 1;
  }
  return rows;
}

function parseTabDelimited(text: string, leftOut?: LeftOutColumns) {
  const rows = tabRows(text);
  if (!rows.length) return [];
  let visualIdx = 0, audioIdx = 1, startIdx = 0;
  const header = (rows[0] as string[]).map(function (c) { return c.toLowerCase(); });
  const idxs = columnIndicesFromHeader(header, rows.slice(1));
  if (idxs.visualIdx !== -1 || idxs.audioIdx !== -1) {
    startIdx = 1;
    if (idxs.visualIdx !== -1) visualIdx = idxs.visualIdx;
    if (idxs.audioIdx !== -1) audioIdx = idxs.audioIdx;
  }
  const lastField = Math.max(visualIdx, audioIdx);
  const restColumn = startIdx === 0 || !header.slice(lastField + 1).some(cell => cell.trim()) ? lastField : -1;
  if (startIdx && leftOut) {
    const own = ["start", "status", "read"].every(name => header.includes(name));
    const names = leftOutColumns(rows[0] as string[], c => c === visualIdx || c === audioIdx, c => rows.slice(1).map(row => row[c] ?? ""), own);
    if (names.length) leftOut(names);
  }
  const out = [];
  for (let i = startIdx; i < rows.length; i++) {
    const row = rows[i] as string[];
    const v = (visualIdx === restColumn ? row.slice(visualIdx).join(" ") : row[visualIdx] || "").trim();
    const a = (audioIdx === restColumn ? row.slice(audioIdx).join(" ") : row[audioIdx] || "").trim();
    if (v || a) out.push({ visualText: v, audioText: a });
  }
  return out;
}

function parseLabeledLines(text: string) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const rows: ParsedImportTextRow[] = [];
  let current: ParsedImportTextRow | null = null, currentField: "visualText" | "audioText" | null = null;
  const order = lines.map(line => VISUAL_LABEL_RE.test(line) ? "v" : AUDIO_LABEL_RE.test(line) ? "a" : line.trim() ? "." : " ").join("").trim();
  const count = (mark: RegExp) => order.split(mark).length - 1;
  // why: an audio line before VISUAL-first pairs is a cold open; blank lines mostly above VISUAL show such pairs.
  const visualBlocks = count(/ v/) * (count(/a/) - 1) > count(/ a/) * count(/v/);
  const first = /^(?:av){2,}$/.test(order.replace(/[ .]/g, "")) && !visualBlocks ? "audioText" : "visualText";
  lines.forEach(function (line) {
    const vMatch = line.match(VISUAL_LABEL_RE);
    const match = vMatch || line.match(AUDIO_LABEL_RE);
    if (match) {
      currentField = vMatch ? "visualText" : "audioText";
      if (!current || currentField === first) {
        if (current && (current.visualText || current.audioText)) rows.push(current);
        current = { visualText: "", audioText: "" };
      }
      current[currentField] = (current[currentField] ? current[currentField] + " " : "") + (match[2] || "");
      return;
    }
    if (line.trim() === "" || !current || !currentField) return;
    current[currentField] = (current[currentField] ? current[currentField] + " " : "") + line.trim();
  });
  if (current && ((current as ParsedImportTextRow).visualText || (current as ParsedImportTextRow).audioText)) rows.push(current);
  return rows;
}

function parseAlternatingLines(text: string) {
  const lines = text.replace(/\r\n/g, "\n").split("\n").map(function (l) { return l.trim(); }).filter(Boolean);
  const out = [];
  for (let i = 0; i < lines.length; i += 2) {
    out.push({ visualText: lines[i] || "", audioText: lines[i + 1] || "" });
  }
  return out;
}

function parseTwoColumnText(text: string, leftOut?: LeftOutColumns) {
  // why: the checksum covers the whole file, so it is checked before a tail or table is cut away.
  const signed = signedAsStackedCommonMark(String(text || "")) ? parseStackedMarkdownExport(text, true) : null;
  if (signed) return signed;
  const signedTable = signedAsTableCommonMark(String(text || ""));
  text = markdownExportScript(text);
  const detected = detectTwoColumnFormat(text);
  if (detected === "stacked") return parseStackedMarkdownExport(text, false);
  if (detected === "table") {
    const table = parseMarkdownTable(text, { leftOut });
    if (signedTable) return table.map(row => ({ ...row, commonMark: true, brTags: true }));
    if (!text.includes("<!-- CommonMark table sha256:")) return table;
    return table.map(row => ({ ...row, visualText: unescapeMarkdownBlocks(row.visualText), audioText: unescapeMarkdownBlocks(row.audioText) }));
  }
  if (detected === "tab") return parseTabDelimited(text, leftOut);
  if (detected === "labels") return parseLabeledLines(text);
  return parseAlternatingLines(text);
}

function withoutDataBlock(text: string): string {
  const at = ("\n" + text).indexOf("\n" + MD_DATA_NOTE);
  return at === -1 ? text : text.slice(0, at);
}

export function parseImportRows(text: string, mode: string, leftOut?: LeftOutColumns) {
  text = withoutDataBlock(text.replace(/\r\n?/g, "\n"));
  if (mode === "twocolumn") return parseTwoColumnText(text, leftOut);
  return splitImportText(text, mode).map(function (c) { return { visualText: "", audioText: c }; });
}

