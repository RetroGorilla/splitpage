import type { ExportServices } from "../../application/export/services.ts";
import type { ExportDocument } from "../../core/document/export-document.ts";
import type { ImportedRow, LeftOutColumns } from "../../application/formats/import-formats.ts";
import type { TableCell } from "./export-projections.ts";
import { audioDirectionsHtml } from "./audio-import.ts";
import { audioColumn, leftOutColumns, spokenColumn, visualColumn, wordsColumn } from "./script-column.ts";
import { beatFacts, breakdownRows, breakdownTable, brollTable, commentBodyText } from "./export-projections.ts";
import { exportBrollBeats, exportComments, exportFacts } from "./export-kit.ts";
import { makeId } from "../identity/ids.ts";
import { exportServices } from "../../application/export/services.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";
import { toPlainText } from "../../core/text/projections.ts";
import { rowVideoLinks } from "../../core/document/gallery.ts";
import { videoLinkText } from "../storage/02d-gallery.ts";

export interface ScriptTable {
  head: string[];
  beats: { status: string; cells: TableCell[] }[];
  summary: TableCell[][];
  commentHead: string[];
  comments: { reply: boolean; resolved: boolean; cells: TableCell[] }[];
}

const CSV_FORMULA_PREFIX = /^'*[=+@-]/;

function csvEscape(v: unknown): string {
  const value = String(v == null ? "" : v);
  const s = CSV_FORMULA_PREFIX.test(value) ? "'" + value : value;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function buildBreakdownCsv(doc: ExportDocument, services: ExportServices = exportServices()): string {
  const t = breakdownTable(doc, services);
  const lines = [t.head.join(",")];
  t.rows.forEach(function (r) { lines.push(r.cells.map(csvEscape).join(",")); });
  if (lines.length === 1) lines.push(csvEscape("(nothing labelled yet)"));
  return "﻿" + lines.join("\r\n");
}

export function buildBrollCsv(doc: ExportDocument, services: ExportServices = exportServices()): string {
  const t = brollTable(doc, services);
  const lines = [t.head.join(",")];
  t.rows.forEach(function (r) { lines.push(r.cells.map(csvEscape).join(",")); });
  if (lines.length === 1) lines.push(csvEscape("(no b-roll yet)"));
  return "﻿" + lines.join("\r\n");
}

const CSV_HEAD = ["Beat", "Start", "Status", "Read", "Read set by hand", "Visual", "Audio", "Tags", "B-roll", "Open comments"];
// why: A quoted header distinguishes the reversible escape from literal apostrophes in older CSVs.
const CSV_GUARDED_HEAD = CSV_HEAD.map(label => label === "Visual" ? '"Visual"' : label).join(",");

function beatTagLists(doc: ExportDocument): Record<string, string[]> {
  const byBeat: Record<string, { label: string; names: string[] }[]> = {};
  breakdownRows(doc).forEach(function (r) {
    if (r.inScript === "no") return;
    r.beats.forEach(function (n) {
      const i = n;
      const list = byBeat[i] = byBeat[i] || [];
      const last = list[list.length - 1];
      if (last && last.label === r.categoryLabel) last.names.push(r.name);
      else list.push({ label: r.categoryLabel, names: [r.name] });
    });
  });
  const out: Record<string, string[]> = {};
  Object.entries(byBeat).forEach(function ([i, groups]) {
    out[i] = groups.map(function (g) { return g.label + ": " + g.names.join(", "); });
  });
  return out;
}

function beatBrollLists(doc: ExportDocument, services: ExportServices): Record<string, string[]> {
  const byBeat: Record<string, string[]> = {};
  exportBrollBeats(doc, services).forEach(function (g) {
    if (!g.beat) return;
    byBeat[g.beat] = g.items.map(function (r) {
      return r.name + " (" + (r.shot ? "filmed" : "to film") + (r.flagged ? ", flagged" : "") + ")";
    });
  });
  return byBeat;
}

const COMMENT_HEAD = ["No.", "Location", "Status", "Assigned to", "Author", "Date", "Quoted text", "Comment"];

export function scriptTable(doc: ExportDocument, services: ExportServices = exportServices(),
  audio?: { readonly directions: "doubled" }): ScriptTable {
  const facts = exportFacts(doc, services);
  const beats = beatFacts(doc, services);
  const tags = beatTagLists(doc);
  const broll = beatBrollLists(doc, services);
  const comments = exportComments(doc, { pieces: true }, services);
  const open: Record<number, number[]> = {};
  comments.forEach(function (c) {
    if (c.number && c.rowIndex >= 0) (open[c.rowIndex] = open[c.rowIndex] || []).push(c.number);
  });
  const blank = CSV_HEAD.map(function () { return ""; });
  function summary(label: string, status: string, read: string): TableCell[] {
    const cells = blank.slice();
    cells[0] = label;
    cells[2] = status;
    cells[3] = read;
    return cells;
  }

  const out: ScriptTable = { head: CSV_HEAD.slice(), beats: [], summary: [], commentHead: COMMENT_HEAD.slice(), comments: [] };
  doc.beats.forEach(function (row, i) {
    const f = beats[i];
    if (!f) throw new Error("Missing scene facts");
    out.beats.push({ status: f.status.id, cells: [
      f.number,
      f.start,
      f.status.label,
      f.read,
      f.readSet ? "yes" : "",
      [toPlainText(services.cellOf(row.visualText)), ...rowVideoLinks(row).map(l => "▶ " + videoLinkText(l))]
        .filter(Boolean).join("\n"),
      toPlainText(services.cellOf(row.audioText), audio),
      (tags[f.number] || []).join("; "),
      (broll[f.number] || []).join("; "),
      (open[i] || []).sort(function (a, b) { return a - b; }).join(", ")
    ] });
  });
  out.summary.push(summary("Total", facts.beats ? facts.status.shot + " of " + facts.beats + " filmed" : "", facts.runtime));
  if (facts.target) {
    out.summary.push(summary("Target", facts.target.delta === "0:00" ? "on target"
      : facts.target.delta + (facts.target.over ? " over" : " under"), facts.target.text));
  }
  comments.forEach(function (c) {
    out.comments.push({ reply: false, resolved: !!c.resolved, cells: [
      c.number || "",
      c.where,
      c.resolved ? "Resolved" + (c.resolvedBy ? " by " + c.resolvedBy : "") : "Open",
      c.assignee,
      c.author,
      c.when,
      c.quoted,
      commentBodyText(c)
    ] });
    c.replies.forEach(function (rp) {
      out.comments.push({ reply: true, resolved: !!c.resolved, cells: ["", "", "", "", "↳ " + rp.author, rp.when, "", commentBodyText(rp)] });
    });
  });
  return out;
}

export function buildCsv(doc: ExportDocument, services: ExportServices = exportServices()): string {
  // why: the CSV reader takes doubled brackets for a direction and single ones for words.
  const t = scriptTable(doc, services, { directions: "doubled" });
  const line = function (cells: readonly TableCell[]) { return cells.map(csvEscape).join(","); };
  const guarded = t.beats.some(beat => beat.cells.some(cell => CSV_FORMULA_PREFIX.test(String(cell))));
  const lines = [guarded ? CSV_GUARDED_HEAD : t.head.join(",")];
  t.beats.forEach(function (s) { lines.push(line(s.cells)); });
  t.summary.forEach(function (cells) { lines.push(line(cells)); });
  if (t.comments.length) {
    lines.push("");
    lines.push(csvEscape("Comments"));
    lines.push(t.commentHead.join(","));
    t.comments.forEach(function (c) { lines.push(line(c.cells)); });
  }
  return "﻿" + lines.join("\r\n");
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "", inQuotes = false;
  const src = text.split("").filter(function (ch) {
    const code = ch.charCodeAt(0);
    return code > 31 || code === 9 || code === 10;
  }).join("");
  for (let i = 0; i < src.length; i++) {
    const ch = src.charAt(i);
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') { inQuotes = true; continue; }
    if (ch === ",") { row.push(field); field = ""; continue; }
    if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; continue; }
    field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter(function (r) { return r.some(function (c) { return c.trim(); }); });
}

const BEAT_NUMBER = /^(?:[A-Z]+\.\d+|\d{1,4}[a-z]?)$/i;

function looksLikeIndexColumn(table: readonly (readonly string[])[], from: number): boolean {
  let checked = 0;
  for (let i = from; i < table.length && checked < 8; i++) {
    const cell = (table[i]?.[0] || "").trim();
    if (!cell) continue;
    checked++;
    if (!BEAT_NUMBER.test(cell)) return false;
  }
  return checked > 0;
}

const CSV_INDEX_OR_TIME = /^(no\.?|#|number|index|time|timecode|start|end|duration|length)$/;
const CSV_AUXILIARY = /^(status|notes?|comments?)$/;
const CSV_AUDIO_HEADING = /^(?:audio|voice(?:[ -]?over)?|vo|narration|dialogue|script|line)s?(?:\s*\([^()]*\))?$/;

// why: beside a column that may hold the visuals under another name, such as "Shot description", B-roll is extra.
function cutawaysAsVisual(table: readonly (readonly string[])[], head: readonly string[], cutaways: number, audio: number): number {
  const numbered = looksLikeIndexColumn(table, 1);
  const other = head.slice(0, Math.max(cutaways, audio)).some((name, i) =>
    i !== cutaways && i !== audio && !(i === 0 && numbered) && !CSV_INDEX_OR_TIME.test(name) && !CSV_AUXILIARY.test(name));
  return other ? -1 : cutaways;
}

function inferCsvColumn(table: readonly (readonly string[])[], head: readonly string[], named: number, numbered: boolean): number {
  const column = head.findIndex((name, i) => i !== named && !(i === 0 && numbered) && name !== "beat" && !CSV_INDEX_OR_TIME.test(name));
  return column === -1 && table.some(row => row.length > head.length) ? head.length : column;
}

export function csvToRows(text: unknown, leftOut?: LeftOutColumns): ImportedRow[] {
  const source = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const table = parseCsv(source), headLine = source.split("\n", 1)[0];
  // why: Excel drops the header's quotes when it saves; a cell with a bare prefix shows an older, unescaped export.
  const guarded = headLine === CSV_GUARDED_HEAD ||
    headLine === CSV_HEAD.join(",") && !table.some(row => row.some(cell => /^[=+@-]/.test(cell)));
  const first = table[0];
  if (!first) return [];
  let vi: number, ai: number, start = 0;
  const head = first.map(function (c) { return c.trim().toLowerCase(); });
  const cells = (column: number) => table.slice(1).map(row => row[column] ?? "");
  const namedVisual = visualColumn(head, c => /^(visual|video|picture|image|shot|action)s?$/.test(c), cells);
  const namedAudio = head.findIndex(function (c) { return /^(audio|voice|vo|narration|dialogue|script|line)s?\b/.test(c); });
  const cutaways = head.findIndex(function (c) { return /^(b-?roll|screen)s?$/.test(c); });
  const ha = audioColumn(head, (c, i) => i === namedAudio || /^voiceovers?$/.test(c), cells);
  const hv = namedVisual === -1 && cutaways !== -1 && ha !== -1 ? cutawaysAsVisual(table, head, cutaways, ha) : namedVisual;
  // why: "B-roll" or "Voiceover" alone may be a first beat's own words, so only the two together make a header.
  const looksLikeHeader = namedVisual !== -1 || namedAudio !== -1 || cutaways !== -1 && ha !== -1 ||
    head.some(function (c) { return /^(scene|beat|shot|no\.?|#|number|index)$/.test(c); });

  if (hv !== -1 && ha !== -1) {
    vi = hv; ai = ha; start = 1;
  } else {
    const numbered = first.length >= 2 && looksLikeIndexColumn(table, looksLikeHeader ? 1 : 0);
    // why: an audio prefix by itself can label a different column, such as "Voice actor".
    const audio = looksLikeHeader ? audioColumn(head, name => CSV_AUDIO_HEADING.test(name), cells) : -1;
    if (hv !== -1 && !(hv === 0 && numbered)) {
      const words = wordsColumn(head, cells);
      vi = hv; ai = words === -1 ? inferCsvColumn(table, head, hv, numbered) : words;
    } else if (audio !== -1 && !(audio === 0 && numbered)) {
      vi = inferCsvColumn(table, head, audio, numbered); ai = audio;
    } else if (numbered) {
      vi = 1; ai = first.length >= 3 ? 2 : -1;
    } else {
      vi = 0; ai = 1;
    }
  }
  if (looksLikeHeader && start === 0) start = 1;
  if (start) ai = spokenColumn(head, ai, vi, cells);

  const ours = (head[0] === "scene" || head[0] === "beat") && head.indexOf("status") !== -1 && namedVisual !== -1 && namedAudio !== -1;
  if (start && leftOut) {
    // why: our own export ends in totals and comments, which are not beats and hold nothing of a column's own.
    const beats = table.slice(start).filter(r => !ours || BEAT_NUMBER.test((r[0] || "").trim()));
    const names = leftOutColumns(first, c => c === vi || c === ai, c => beats.map(r => r[c] ?? ""), ours && head.includes("start"));
    if (names.length) leftOut(names);
  }

  const out: ImportedRow[] = [];
  for (let i = start; i < table.length; i++) {
    const r = table[i];
    if (!r) throw new Error("Missing CSV row");
    if (ours && (r[0] || "").trim() === "Comments" && r.slice(1).every(function (c) { return !c.trim(); })) break;
    const v = csvImportCell(r[vi], guarded), a = csvImportCell(r[ai], guarded);
    if (!v && !a && !(ours && BEAT_NUMBER.test((r[0] || "").trim()))) continue;
    out.push({
      id: makeId(),
      visualText: escapeHtml(v).replace(/\n/g, "<br>"),
      imageRef: null,
      audioText: audioDirectionsHtml(escapeHtml(a).replace(/\n/g, "<br>"), "balanced")
    });
  }
  return out;
}

function csvImportCell(cell: string | undefined, guarded: boolean): string {
  const text = cell || "";
  return (guarded && text.startsWith("'") && CSV_FORMULA_PREFIX.test(text) ? text.slice(1) : text).trim();
}
