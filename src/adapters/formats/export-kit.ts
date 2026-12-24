import type { ExportServices } from "../../application/export/services.ts";
import type { ExportDocument } from "../../core/document/export-document.ts";
import { exportServices } from "../../application/export/services.ts";
import { RECORD_CONFLICT_FIELD } from "../../core/document/record-conflict.ts";
import { DEFAULT_WPM, targetLengthOf } from "../../core/document/timing.ts";
import { brollSortedForList } from "../../core/production/broll.ts";
import { TAG_CATEGORIES, rowStatus } from "../../core/production/looks.ts";
import { formatDuration, rowSeconds as rowSecondsIn, targetClock } from "../../core/production/timing.ts";
import { tagPrintColor } from "./print-colors.ts";
import { graphemeSafePrefix } from "../../core/document/text-policy.ts";
import { shotRecordForFile } from "../../core/production/broll-view.ts";
import { sendableAssetPath } from "../../core/production/asset-path.ts";
import { breakdownRows, commentEntries, beatFacts } from "./export-projections.ts";
import type { ShotRecord } from "../../core/production/broll-view.ts";
import type { CommentEntry, CommentOptions } from "./export-projections.ts";
import { toDocxRuns } from "../../core/text/projections.ts";
import type { DocxRun } from "../../core/text/projections.ts";

export type ExportRun = Omit<DocxRun, "tag"> & {
  tag?: { cat: string; name: string; color?: string | null };
  markers?: number[];
};

export function exportRuns(html: unknown, nums: Readonly<Record<string, number>>, services: ExportServices = exportServices()): ExportRun[] {
  const runs: ExportRun[] = toDocxRuns(services.cellOf(html), { annotate: true });
  runs.forEach(function (r, i) {
    if (r.tag) r.tag = { cat: r.tag.cat, name: r.tag.name, color: tagPrintColor(r.tag.cat) };
    if (!r.cmt) return;
    let next: ExportRun | null = null;
    for (let k = i + 1; k < runs.length; k++) {
      const candidate = runs[k];
      if (!candidate) throw new Error("Missing export run");
      if (candidate.text === "\n") continue;
      if (candidate.dir && (candidate.text === "(" || candidate.text === ")") && !candidate.cmt) continue;
      next = candidate;
      break;
    }
    const nextIds = (next && next.cmt) || [];
    const ending = r.cmt.filter(function (id) { return nextIds.indexOf(id) === -1 && nums[id]; }).reverse();
    if (ending.length) r.markers = ending.map(function (id) {
      const number = nums[id];
      if (number === undefined) throw new Error("Missing export comment number");
      return number;
    });
  });
  return runs;
}

export interface ExportFacts {
  title: string;
  beats: number;
  seconds: number;
  runtime: string;
  target: { seconds: number; text: string; delta: string; over: boolean } | null;
  status: { todo: number; ready: number; shot: number };
  words: number;
  wpm: number;
  exportedAt: Date;
  date: string;
}
interface ExportComment extends CommentEntry {
  number: number | null;
  beat: string;
  where: string;
}
interface BrollBeat {
  label: string;
  beat: string;
  start: string;
  done: number;
  total: number;
  items: (ShotRecord & { id: string })[];
}
export const PRINT_TOKENS = {
  text: "--text", dim: "--text-dim", faint: "--text-faint", border: "--border",
  borderStrong: "--border-strong", surface2: "--surface-2", visual: "--visual",
  visualSoft: "--visual-soft", audio: "--audio", audioSoft: "--audio-soft", broll: "--broll"
};

export const PRINT_COLORS = {
  text: "171613",
  dim: "4E4D48",
  faint: "64635E",
  border: "DCDAD4",
  borderStrong: "C9C7C1",
  surface2: "E9E8E4",
  visual: "2863AB",
  visualSoft: "E3ECF7",
  audio: "9E5800",
  audioSoft: "F6EBDC",
  broll: "00717F"
};

export const STATUS_PRINT = {
  todo: { color: PRINT_COLORS.faint, lamp: "outline" },
  ready: { color: PRINT_COLORS.audio, lamp: "fill" },
  shot: { color: PRINT_COLORS.text, lamp: "check" }
};

export const TAG_STATUS_PRINT = {
  needed: { color: PRINT_COLORS.faint, lamp: "outline" },
  sourcing: { color: PRINT_COLORS.audio, lamp: "half" },
  have: { color: PRINT_COLORS.text, lamp: "fill" },
  returned: { color: PRINT_COLORS.faint, lamp: "ring" }
};

export function exportDateText(d: Date): string {
  try {
    return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long", year: "numeric" }).format(d);
  } catch (e) {
    return d.toDateString();
  }
}

function plural(n: number, one: string, many?: string): string { return n + " " + (n === 1 ? one : (many || one + "s")); }

export function exportDay(doc: ExportDocument): Date {
  const at = new Date(doc.capturedAt);
  return new Date(at.getFullYear(), at.getMonth(), at.getDate());
}

export function exportFacts(doc: ExportDocument, services: ExportServices = exportServices()): ExportFacts {
  const s = doc.document;
  const readers = services.productionReaders;
  const rows = s.rows || [];
  let seconds = 0, words = 0;
  const status = { todo: 0, ready: 0, shot: 0 };
  rows.forEach(function (r) {
    seconds += rowSecondsIn(r, s, readers);
    words += readers.wordCount(r.audioText);
    const st = rowStatus(r.status) || rowStatus("todo");
    if (!st) throw new Error("Missing row status");
    status[st.id]++;
  });
  const target = targetLengthOf({ targetSeconds: s.targetSeconds });
  const clock = target === null ? null : targetClock(seconds, target);
  const when = new Date(doc.capturedAt);
  return {
    title: s.title || "Untitled Script",
    beats: rows.length,
    seconds: seconds,
    runtime: formatDuration(seconds),
    target: clock ? { seconds: target ?? 0, text: clock.target, delta: clock.delta, over: clock.over } : null,
    status: status,
    words: words,
    wpm: typeof s.wordsPerMinute === "number" && s.wordsPerMinute ? s.wordsPerMinute : DEFAULT_WPM,
    exportedAt: when,
    date: exportDateText(when)
  };
}

export function exportSummaryParts(facts: ExportFacts): string[] {
  const out = [plural(facts.beats, "beat"), facts.runtime + " running time"];
  if (facts.target) {
    out.push("Target " + facts.target.text + " · " +
      (facts.target.delta === "0:00" ? "on target" : facts.target.delta + (facts.target.over ? " over" : " under")));
  }
  if (facts.beats) out.push(facts.status.shot + " of " + facts.beats + " filmed");
  return out;
}

export function exportComments(doc: ExportDocument, opts?: CommentOptions | null, services: ExportServices = exportServices()): ExportComment[] {
  const nums = doc.commentNumbers;
  const list: ExportComment[] = commentEntries(doc, Object.assign({ clockMode: doc.clockMode }, opts || { pieces: true }), services).map(function (c) {
    const beat = doc.numbering.beats[doc.beats[c.rowIndex]?.id ?? ""]?.full ?? "";
    const field = c.field === "audioText" ? "Audio" : "Visual";
    return Object.assign(c, {
      number: c.field === "tag" ? null : nums[c.id] || null,
      beat: beat,
      where: c.field === "tag" || c.field === RECORD_CONFLICT_FIELD ? c.location : c.field === "title" ? "Document title" : beat ? "Beat " + beat + " · " + field : "Deleted beat"
    });
  });
  let i = 0;
  while (i < list.length) {
    const first = list[i];
    if (!first) throw new Error("Missing export comment");
    let j = i;
    const slots: number[] = [];
    const numbered: ExportComment[] = [];
    while (j < list.length) {
      const entry = list[j];
      if (!entry || entry.rowIndex !== first.rowIndex || entry.field !== first.field) break;
      if (entry.number) { slots.push(j); numbered.push(entry); }
      j++;
    }
    numbered.sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
    slots.forEach((slot, index) => {
      const entry = numbered[index];
      if (!entry) throw new Error("Missing numbered export comment");
      list[slot] = entry;
    });
    i = j;
  }
  return list;
}

export function breakdownGroups(doc: ExportDocument) {
  const rows = breakdownRows(doc);
  return TAG_CATEGORIES.map(function (cat) {
    return {
      catId: cat.id,
      label: cat.plural,
      color: tagPrintColor(cat.id),
      items: rows.filter(function (r) { return r.catId === cat.id; })
        .map(function (r) { return r.path ? { ...r, path: sendableAssetPath(r.path) } : r; })
    };
  }).filter(function (g) { return g.items.length; });
}

export function exportBrollBeats(doc: ExportDocument, services: ExportServices = exportServices()): BrollBeat[] {
  const facts = beatFacts(doc, services);
  const groups: BrollBeat[] = [];
  const byRow: Record<string, BrollBeat> = {};
  brollSortedForList(doc.broll).forEach(function (e) {
    const key = e.rowIndex === -1 ? "none" : String(e.rowIndex);
    let g = byRow[key];
    if (!g) {
      const f = e.rowIndex === -1 ? null : facts[e.rowIndex];
      g = byRow[key] = {
        label: f ? "Beat " + f.number : "Not in the script",
        beat: f ? f.number : "",
        start: f ? f.start : "",
        done: 0,
        total: 0,
        items: []
      };
      groups.push(g);
    }
    const rec = { ...shotRecordForFile(e, doc.people), id: e.id };
    g.items.push(rec);
    g.total++;
    if (rec.shot) g.done++;
  });
  return groups;
}

export function brollSummaryText(groups: readonly BrollBeat[]): string {
  let all = 0, shot = 0, flagged = 0;
  groups.forEach(function (g) {
    g.items.forEach(function (r) { all++; if (r.shot) shot++; if (r.flagged) flagged++; });
  });
  return shot + " of " + all + " filmed" + (flagged ? " · " + flagged + " flagged" : "");
}

const FOOTER_TITLE_MAX = 90;
// why: a footer is one line beside the page number, so wide characters and capitals count for more than one.
const FOOTER_WIDE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60MW@%]|\p{Extended_Pictographic}/u;

export function footerTitle(title: string, suffix = ""): string {
  const room = FOOTER_TITLE_MAX - suffix.length;
  let used = 0, fits = 0;
  for (const char of title) {
    used += FOOTER_WIDE.test(char) ? 2 : /\p{Lu}/u.test(char) ? 1.4 : 1;
    if (used > room) return graphemeSafePrefix(title, fits).replace(/\s+$/, "") + "…" + suffix;
    if (used <= room - 1) fits += char.length;
  }
  return title + suffix;
}
