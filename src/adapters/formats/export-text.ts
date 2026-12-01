import type { ExportServices } from "../../application/export/services.ts";
import type { ExportDocument } from "../../core/document/export-document.ts";
import type { DocumentRow } from "../../core/document/validated.ts";
import type { Frozen } from "../../core/document/freeze.ts";
import type { ExportAssets } from "../../application/export/assets.ts";
import type { Marks, Run } from "../../core/text/runs.ts";
import type { ExportFacts } from "./export-kit.ts";
import type { ShotRecord } from "../../core/production/broll-view.ts";
import type { BeatFacts } from "./export-projections.ts";
import { capturedPicture, capturedRowPicture, exportAssetsNow } from "./export-assets.ts";
import { rowImageDataUrl } from "../storage/02c-blobs.ts";
import { rowImage, rowImageKey } from "../../core/document/media.ts";
import { videoLinkText } from "../storage/02d-gallery.ts";
import { isOtherFileLink, morePictureRefs, rowVideoLinks, videoLinkLabel } from "../../core/document/gallery.ts";
import {
  breakdownGroups,
  brollSummaryText,
  exportBrollBeats,
  exportComments,
  exportFacts,
  exportSummaryParts,
  exportTarget
} from "./export-kit.ts";
import { beatFacts, scriptSceneFacts, breakdownRows, commentBodyText, commentEntries } from "./export-projections.ts";
import { exportServices } from "../../application/export/services.ts";
import { base64Encode } from "../../core/document/media.ts";
import { formatDuration, formatTimecode, pad2 } from "../../core/production/timing.ts";
import { normalizeTargetLength } from "../../core/document/timing.ts";
import { deriveDocumentNumbering } from "../../core/document/numbering.ts";
import { escapeCommonMark, toCommonMark, toMarkdown, toPlainText } from "../../core/text/projections.ts";
import { STACKED_COMMONMARK } from "./markdown-table.ts";

type Row = Frozen<DocumentRow>;
interface MarkdownOptions {
  beats?: number | undefined;
  assets?: ExportAssets | null | undefined;
  export?: boolean | undefined;
}

function mdCell(value: unknown): string {
  return String(value == null ? "" : value)
    .replace(/\|/g, "\\|")
    .replace(/\r\n|\r|\n/g, " ");
}

function appendMarkdownTail(lines: string[], doc: ExportDocument, opts: MarkdownOptions | null | undefined, services: ExportServices): void {
  if (opts && opts.export) { appendExportTail(lines, doc, services); return; }
  // why: Saved Markdown's human half is frozen, including its historical row labels.
  const breakdown = breakdownRows(doc, true);
  if (breakdown.length) {
    lines.push("## Production breakdown");
    lines.push("");
    lines.push("| Category | Item | Status | Assigned to | Mentions | Scenes | Notes |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- |");
    breakdown.forEach(function (r) {
      lines.push("| " + [r.categoryLabel, r.name, r.statusLabel, r.owner, r.mentions,
                         r.beats.join(", "), r.notes].map(mdCell).join(" | ") + " |");
    });
    lines.push("");
  }

  const comments = commentEntries(doc, { pieces: true, clockMode: doc.clockMode, project: true }, services);
  if (comments.length) {
    lines.push("## Comments");
    lines.push("");
    comments.forEach(function (c) {
      lines.push("**" + c.location + "**" +
                 (c.resolved ? " _(resolved" + (c.resolvedBy ? " by " + c.resolvedBy : "") + ")_" : "") +
                 (c.assignee ? " _(assigned to " + c.assignee + ")_" : "") +
                 " — " + c.author + (c.when ? " · " + c.when : ""));
      lines.push("");
      if (c.quoted) {
        lines.push("> " + c.quoted.split(/\r\n|\r|\n/).join("  \n> "));
        lines.push("");
      }
      lines.push((commentBodyText(c) || "_(empty)_").split(/\r\n|\r|\n/).join("  \n"));
      c.replies.forEach(function (rp) {
        lines.push("");
        lines.push("> ↳ **" + rp.author + "**" + (rp.when ? " · " + rp.when : "") + ":  " +
                   (commentBodyText(rp) || "_(empty)_").split(/\r\n|\r|\n/).join("  \n> "));
      });
      lines.push("");
      lines.push("---");
      lines.push("");
    });
  }
}

type MetaFacts = Parameters<typeof exportSummaryParts>[0] & Pick<ExportFacts, "date">;

export function exportMetaLine(facts: MetaFacts): string {
  return exportSummaryParts(facts).concat(facts.date).join(" · ");
}

function stackedMetaLine(facts: MetaFacts): string {
  return "_" + exportMetaLine(facts) + STACKED_COMMONMARK + "_";
}

function markdownSectionHeading(name: string, total: string): string {
  return "## " + markdownSectionName(name) + " · " + total;
}

function stackedBeatHeading(number: string, start: string): string {
  return "### Beat " + number + " · " + start;
}

function clockSeconds(text: string | undefined): number {
  const clock = /^(?:(\d+):)?(\d+):([0-5]\d)$/.exec(text ?? "");
  return clock ? Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]) : NaN;
}

function writtenMetaFacts(summary: string): MetaFacts | null {
  const parts = summary.split(" · ");
  const date = parts[parts.length - 1];
  if (!date) return null;
  const seconds = clockSeconds(parts[1]?.split(" ")[0]);
  const beats = Number(parts[0]?.split(" ")[0]), shot = Number(parts[parts.length - 2]?.split(" ")[0]);
  const target = parts.length > 4 ? clockSeconds(parts[2]?.split(" ")[1]) : null;
  if (!Number.isInteger(beats) || !Number.isInteger(shot) || shot < 0 || shot > beats) return null;
  if (target !== null && normalizeTargetLength(target) !== target) return null;
  return {
    beats,
    runtime: formatDuration(seconds),
    target: target === null ? null : exportTarget(seconds, target),
    status: { shot },
    date
  };
}

export function writtenAsStackedCommonMark(lines: readonly string[], at: number): boolean {
  const first = deriveDocumentNumbering({ rows: [{ id: "first" }] }).beats["first"];
  const title = lines[at] ?? "", meta = lines[at + 2] ?? "", section = lines[at + 4] ?? "";
  const facts = writtenMetaFacts(meta.slice(1, -(STACKED_COMMONMARK.length + 1)));
  const split = section.lastIndexOf(" · ");
  const sectionName = section.slice(3, split).replace(/\\(.)/g, "$1");
  return !!first && !!facts && split > 0 &&
    title === markdownTitleLine(title.slice(2)) && lines[at + 1] === "" &&
    meta === stackedMetaLine(facts) && lines[at + 3] === "" &&
    (sectionName === first.scene.letter || sectionName.startsWith(first.scene.letter + " ")) &&
    section === markdownSectionHeading(sectionName, formatDuration(clockSeconds(section.slice(split + 3)))) && lines[at + 5] === "" &&
    lines[at + 6] === stackedBeatHeading(first.full, formatTimecode(0));
}

function mdBeatFactsLine(f: BeatFacts): string {
  return "**" + f.status.label + "** · Read " + f.read + (f.readSet ? ", set by hand" : "");
}

function mdReadCell(f: BeatFacts): string {
  return f.read + (f.readSet ? ", set by hand" : "");
}

function mdMarkerRun(numbers: number[], marks: Marks): Run {
  return {
    text: numbers.map(function (n) { return "<sup>" + n + "</sup>"; }).join(""),
    marks: marks
  };
}

function markdownWithMarkers(html: unknown, nums: Readonly<Record<string, number>>, services: ExportServices): string {
  const escaped = escapeCommonMark(services.cellOf(html));
  const cell = escaped.runs;
  if (!cell.some(function (r) { return r.marks && r.marks.cmt; })) return toCommonMark(escaped);
  const out: Run[] = [];
  cell.forEach(function (r, i) {
    const ids = r.marks && r.marks.cmt;
    const next = cell[i + 1];
    const nextIds = (next && next.marks && next.marks.cmt) || [];
    const ending = (ids || []).filter(function (id) { return nextIds.indexOf(id) === -1 && nums[id]; })
      .map(function (id) { return nums[id] ?? 0; })
      .sort(function (a, b) { return a - b; });
    if (!ending.length) { out.push(r); return; }
    const own: Marks = { ...r.marks };
    delete own.cmt;
    const tail = r.atom ? null : /\s+$/.exec(r.text);
    if (tail && tail.index > 0) {
      out.push({ text: r.text.slice(0, tail.index), marks: r.marks });
      out.push(mdMarkerRun(ending, own));
      out.push({ text: tail[0], marks: r.marks });
      return;
    }
    out.push(r);
    const carried: Marks = {};
    function carry(key: keyof typeof own): void {
      const value = own[key];
      if (key !== "tag" && next && !next.atom && next.marks[key] === value && value !== undefined) Object.assign(carried, { [key]: value });
    }
    carry("b"); carry("i"); carry("u"); carry("s"); carry("hl");
    carry("dir"); carry("cue"); carry("href");
    out.push(mdMarkerRun(ending, carried));
  });
  return toCommonMark({ runs: out });
}

function mdHardBreaks(md: string): string {
  return md.replace(/([^\n])\n(?=[^\n])/g, "$1  \n");
}

function mdLine(value: unknown): string {
  return String(value == null ? "" : value).replace(/\s*(\r\n|\r|\n)\s*/g, " ").trim();
}

function mdBrollTask(r: ShotRecord): string {
  const parts: string[] = [];
  if (r.location) parts.push(mdLine(r.location));
  if (r.owner) parts.push(mdLine(r.owner));
  if (r.props.length) parts.push("Props: " + r.props.map(mdLine).join(", "));
  if (r.flagged) parts.push("**Flagged**");
  if (r.note) parts.push("Note: " + mdLine(r.note));
  return "- [" + (r.shot ? "x" : " ") + "] " + mdLine(r.name) + (parts.length ? " — " + parts.join(" · ") : "");
}

function appendExportTail(lines: string[], doc: ExportDocument, services: ExportServices): void {
  const groups = breakdownGroups(doc);
  if (groups.length) {
    lines.push("## Production breakdown");
    lines.push("");
    groups.forEach(function (g) {
      lines.push("### " + g.label + " (" + g.items.length + ")");
      lines.push("");
      lines.push("| Item | Status | Beats | Assigned to | Notes |");
      lines.push("| --- | --- | --- | --- | --- |");
      g.items.forEach(function (r) {
        lines.push("| " + [r.name, r.statusLabel, r.beats.join(", "), r.owner || "—", r.notes].map(mdCell).join(" | ") + " |");
      });
      lines.push("");
    });
  }

  const broll = exportBrollBeats(doc, services);
  if (broll.length) {
    lines.push("## B-roll shot list");
    lines.push("");
    lines.push("_" + brollSummaryText(broll) + "_");
    lines.push("");
    broll.forEach(function (g) {
      lines.push("**" + g.label + "**" + (g.start ? " · " + g.start : "") + " · " + g.done + "/" + g.total + " filmed");
      lines.push("");
      g.items.forEach(function (r) { lines.push(mdBrollTask(r)); });
      lines.push("");
    });
  }

  const comments = exportComments(doc, { pieces: true }, services);
  if (comments.length) {
    lines.push("## Comments");
    lines.push("");
    comments.forEach(function (c) {
      lines.push("**" + (c.number ? c.number + " · " : "") + c.where + "**" +
                 (c.resolved ? " _(resolved" + (c.resolvedBy ? " by " + c.resolvedBy : "") + ")_" : "") +
                 (c.assignee ? " _(assigned to " + c.assignee + ")_" : "") +
                 " — " + c.author + (c.when ? " · " + c.when : ""));
      lines.push("");
      if (c.quoted) {
        lines.push("> " + c.quoted.split(/\r\n|\r|\n/).join("  \n> "));
        lines.push("");
      }
      lines.push((commentBodyText(c) || "_(empty)_").split(/\r\n|\r|\n/).join("  \n"));
      c.replies.forEach(function (rp) {
        lines.push("");
        lines.push("> ↳ **" + rp.author + "**" + (rp.when ? " · " + rp.when : "") + ":  " +
                   (commentBodyText(rp) || "_(empty)_").split(/\r\n|\r|\n/).join("  \n> "));
      });
      lines.push("");
      lines.push("---");
      lines.push("");
    });
  }
}

function dataUrlImageExt(dataUrl: string | null | undefined): string {
  const m = /^data:image\/([a-z0-9.+-]+)/i.exec(dataUrl || "");
  const t = m?.[1] ? m[1].toLowerCase() : "jpeg";
  if (t === "jpeg") return "jpg";
  if (t === "svg+xml") return "svg";
  return t;
}

function markdownImageBase(doc: ExportDocument, row: Row): string {
  const number = doc.numbering.beats[row.id];
  if (!number) throw new Error("Missing beat number");
  return "images/beat-" + number.full.replace(".", "-");
}

function markdownImagePath(doc: ExportDocument, row: Row): string {
  const img = rowImage(row);
  return markdownImageBase(doc, row) + "." + dataUrlImageExt(img && img.ref ? "data:" + img.ref.mime : img && img.dataUrl);
}

function markdownHasPicture(row: Row, assets: ExportAssets): boolean {
  const img = rowImage(row);
  return !!img && (!!img.dataUrl || !!(img.ref && assets.picture(img.ref.sha256)));
}

interface MarkdownImage { path: string; bytes: Uint8Array }

function markdownMorePictures(doc: ExportDocument, row: Row, assets: ExportAssets): MarkdownImage[] {
  const out: MarkdownImage[] = [];
  morePictureRefs(row).forEach(function (ref, k) {
    const pic = capturedPicture(assets, ref);
    if (!pic) return;
    out.push({ path: markdownImageBase(doc, row) + "-" + (k + 2) + "." + dataUrlImageExt("data:" + ref.mime), bytes: pic.bytes });
  });
  return out;
}

export function markdownExportImages(doc: ExportDocument, assets: ExportAssets): MarkdownImage[] {
  let out: MarkdownImage[] = [];
  doc.beats.forEach(function (row) {
    const pic = rowImage(row) && capturedRowPicture(assets, row);
    if (pic) out.push({ path: markdownImagePath(doc, row), bytes: pic.bytes });
    out = out.concat(markdownMorePictures(doc, row, assets));
  });
  return out;
}

export function toMarkdownDoc(doc: ExportDocument, opts?: MarkdownOptions | null, services: ExportServices = exportServices()): string {
  const limit = opts && opts.beats;
  const assets = (opts && opts.assets) || exportAssetsNow(doc);
  const facts = exportFacts(doc, services);
  const beats = beatFacts(doc, services);
  const headings = new Map(scriptSceneFacts(doc, beats).map(group => [group.start, group]));
  const nums = doc.commentNumbers;
  const lines: string[] = [];
  lines.push(markdownTitleLine(facts.title));
  lines.push("");
  if (!doc.beats.length) {
    lines.push("_No beats yet._");
    lines.push("");
  } else {
    lines.push(stackedMetaLine(facts));
    lines.push("");
  }
  (limit ? doc.beats.slice(0, limit) : doc.beats).forEach(function (row, i) {
    const heading = headings.get(i);
    if (heading) lines.push(markdownSectionHeading(heading.name, heading.total), "");
    const f = beats[i];
    if (!f) throw new Error("Missing scene facts");
    lines.push(stackedBeatHeading(f.number, f.start));
    lines.push("");
    lines.push(mdBeatFactsLine(f));
    lines.push("");
    if (markdownHasPicture(row, assets)) {
      lines.push("![visual for beat " + f.number + "](" + markdownImagePath(doc, row) + ")");
      lines.push("");
    }
    const more = markdownMorePictures(doc, row, assets);
    more.forEach(function (m, k) {
      lines.push("![visual " + (k + 2) + " for beat " + f.number + "](" + m.path + ")");
      lines.push("");
    });
    const vlinks = rowVideoLinks(row);
    vlinks.forEach(function (l) {
      lines.push(l.href
        ? "▶ [" + videoLinkLabel(l).replace(/([[\]()])/g, "\\$1") + "](" + l.href.replace(/[()\s]/g, encodeURIComponent) + ")"
        : "▶ " + (l.name || "").replace(/([\\`*_[\]<>])/g, "\\$1") + (isOtherFileLink(l) ? " _(file)_" : " _(video file)_"));
    });
    if (vlinks.length) lines.push("");
    const vmd = mdHardBreaks(markdownWithMarkers(row.visualText, nums, services));
    if (vmd) {
      lines.push("*Visual —* " + vmd);
      lines.push("");
    }
    const amd = mdHardBreaks(markdownWithMarkers(row.audioText, nums, services));
    if (amd) {
      lines.push(amd);
      lines.push("");
    } else if (!vmd && !markdownHasPicture(row, assets) && !more.length && !vlinks.length) {
      lines.push("_(blank beat)_");
      lines.push("");
    }
    lines.push("---");
    lines.push("");
  });
  if (!limit) appendMarkdownTail(lines, doc, { export: true }, services);
  return lines.join("\n");
}

function markdownSectionName(name: string): string {
  return name.replace(/[\r\n]+/g, " ").replace(/([\\`*_[\]<>#|])/g, "\\$1");
}

function mdRichTableCell(md: string): string {
  return String(md || "").replace(/\|/g, "\\|").replace(/\r\n|\r|\n/g, "<br>");
}

function capturedRowDataUrl(assets: ExportAssets, row: Row): string | null {
  const img = rowImage(row);
  if (!img) return null;
  if (img.dataUrl) return img.dataUrl;
  const pic = capturedPicture(assets, img.ref);
  return pic ? "data:" + pic.mime + ";base64," + base64Encode(pic.bytes) : null;
}

export function mdBeatCellSource(row: Row, i: number, model?: boolean, assets?: ExportAssets | null, services: ExportServices = exportServices(), number?: string) {
  const toMd = model ? function (html: unknown) { return toMarkdown(services.cellOf(html)); } : services.htmlToMarkdown;
  const text = toMd(row.visualText);
  let visual = text;
  const image = assets ? capturedRowDataUrl(assets, row) : rowImageDataUrl(row);
  if (image) {
    visual = "![visual for beat " + (number ?? pad2(i + 1)) + "](" + image + ")" + (visual ? "<br>" + visual : "");
  }
  return {
    visual: String(visual).replace(/\r\n|\r|\n/g, "<br>").trim(),
    visualText: String(text).replace(/\r\n|\r|\n/g, "<br>").trim(),
    image: image ? rowImageKey(row) : null,
    audio: String(toMd(row.audioText)).replace(/\r\n|\r|\n/g, "<br>").trim()
  };
}

export function markdownTitleLine(title: string): string {
  return "# " + (title || "Untitled Script");
}

export function toMarkdownTableDoc(doc: ExportDocument, opts?: MarkdownOptions | null, services: ExportServices = exportServices()): string {
  const s = doc.document;
  const exporting = !!(opts && opts.export);
  const limit = exporting ? opts?.beats : undefined;
  const assets = (opts && opts.assets) || null;
  const lines: string[] = [];
  lines.push(markdownTitleLine(s.title));
  lines.push("");
  if (exporting && s.rows.length) {
    lines.push("_" + exportMetaLine(exportFacts(doc, services)) + "_");
    lines.push("");
  }
  if (!s.rows.length) {
    lines.push(exporting ? "_No beats yet._" : "_No rows yet._");
  } else if (exporting) {
    const beats = beatFacts(doc, services);
    const headings = new Map(scriptSceneFacts(doc, beats).map(group => [group.start, group]));
    (limit ? s.rows.slice(0, limit) : s.rows).forEach(function (row, i) {
      const heading = headings.get(i);
      if (heading) lines.push("", markdownSectionHeading(heading.name, heading.total), "");
      if (i === 0 || heading) lines.push("| # | Start | Status | Visual | Audio | Read |", "| --- | --- | --- | --- | --- | --- |");
      const f = beats[i];
      if (!f) throw new Error("Missing scene facts");
      const cell = mdBeatCellSource(row, i, false, assets, services, f.number);
      lines.push("| " + [f.number, f.start, f.status.label].join(" | ") + " | " +
                 mdRichTableCell(cell.visual) + " | " + mdRichTableCell(cell.audio) + " | " +
                 mdReadCell(f) + " |");
    });
  } else {
    lines.push("| # | Visual | Audio | Status |");
    lines.push("| --- | --- | --- | --- |");
    s.rows.forEach(function (row, i) {
      const cell = mdBeatCellSource(row, i, false, assets, services);
      lines.push("| " + pad2(i + 1) + " | " + mdRichTableCell(cell.visual) + " | " +
                 mdRichTableCell(cell.audio) + " | " + (row.status || "todo") + " |");
    });
  }
  lines.push("");
  if (!limit) appendMarkdownTail(lines, doc, { export: exporting }, services);
  return lines.join("\n");
}

export function htmlToPlainScript(doc: ExportDocument, services: ExportServices = exportServices()): string {
  const lines = [doc.title || "Untitled Script", ""];
  doc.beats.forEach(function (row) {
    lines.push("[" + (doc.numbering.beats[row.id]?.full ?? "") + "] VISUAL: " + toPlainText(services.cellOf(row.visualText)));
    rowVideoLinks(row).forEach(function (l) { lines.push("      VIDEO: " + videoLinkText(l)); });
    lines.push("      AUDIO: " + toPlainText(services.cellOf(row.audioText)));
    lines.push("");
  });

  const breakdown = breakdownRows(doc);
  if (breakdown.length) {
    lines.push("PRODUCTION BREAKDOWN");
    lines.push("====================");
    lines.push("");
    breakdown.forEach(function (r) {
      const where = r.inScript === "no"
        ? "not in script"
        : r.mentions + " mention" + (r.mentions === 1 ? "" : "s") +
          (r.beats.length ? ", beat" + (r.beats.length === 1 ? " " : "s ") + r.beats.join(", ") : "");
      lines.push(r.categoryLabel + ": " + r.name +
        "  [" + r.statusLabel + "]" +
        (r.owner ? "  —  " + r.owner : "") +
        "  (" + where + ")");
      if (r.notes) {
        r.notes.split(/\r\n|\r|\n/).forEach(function (l) { lines.push("    " + l); });
      }
    });
    lines.push("");
  }

  const comments = commentEntries(doc, { pieces: true, clockMode: doc.clockMode }, services);
  if (comments.length) {
    lines.push("COMMENTS");
    lines.push("========");
    lines.push("");
    comments.forEach(function (c) {
      lines.push(c.location + (c.resolved ? " (resolved)" : "") +
                 "  —  " + c.author + (c.when ? ", " + c.when : ""));
      if (c.quoted) {
        c.quoted.split(/\r\n|\r|\n/).forEach(function (l) { lines.push('  "' + l + '"'); });
      }
      (commentBodyText(c) || "(empty)").split(/\r\n|\r|\n/).forEach(function (l) { lines.push("  " + l); });
      c.replies.forEach(function (rp) {
        lines.push("");
        const prefix = "  > " + rp.author + (rp.when ? ", " + rp.when : "") + ": ";
        (commentBodyText(rp) || "(empty)").split(/\r\n|\r|\n/).forEach(function (l, i) {
          lines.push((i === 0 ? prefix : "    ") + l);
        });
      });
      lines.push("");
      lines.push("------------------------------");
      lines.push("");
    });
  }
  return lines.join("\n");
}
