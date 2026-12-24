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
import { escapeMarkdownBlocks } from "./markdown-blocks.ts";
import { morePictureRefs, rowSlots, rowVideoLinks } from "../../core/document/gallery.ts";
import {
  breakdownGroups,
  brollSummaryText,
  exportBrollBeats,
  exportComments,
  exportFacts,
  exportSummaryParts
} from "./export-kit.ts";
import { beatFacts, scriptSceneFacts, breakdownRows, commentBodyText, commentEntries } from "./export-projections.ts";
import { exportServices } from "../../application/export/services.ts";
import { base64Encode } from "../../core/document/media.ts";
import { pad2 } from "../../core/production/timing.ts";
import { sendableAssetPath } from "../../core/production/asset-path.ts";
import { escapeCommonMark, toCommonMark, toMarkdown, toPlainText } from "../../core/text/projections.ts";
import { MEDIA_END_MARK, MEDIA_LINES_MARK, takeRowMedia, videoLineMarkdown } from "./markdown-media.ts";
import { escapeMarkdownName } from "../../core/text/markdown-name.ts";
import { MD_BEAT_MEDIA_RE, MD_VISUAL_LEAD_RE, signStackedMarkdown, signTableMarkdown } from "./stacked-markdown.ts";

type Row = Frozen<DocumentRow>;
interface MarkdownOptions {
  beats?: number | undefined;
  assets?: ExportAssets | null | undefined;
  export?: boolean | undefined;
}

// why: Markdown passes raw HTML through, so a typed "<img onerror=...>" would run in whatever shows the file
function mdWords(value: unknown): string {
  return String(value == null ? "" : value).replace(/<(?=[a-z/!?])/gi, "&lt;");
}

function mdCell(value: unknown): string {
  return mdTableText(mdWords(value));
}

function mdTableText(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r\n|\r|\n/g, " ");
}

function appendMarkdownTail(lines: string[], doc: ExportDocument, opts: MarkdownOptions | null | undefined, services: ExportServices): void {
  if (opts && opts.export) { appendExportTail(lines, doc, services); return; }
  // why: Saved Markdown's human half is frozen, including its historical row labels. Only mdWords departs from it,
  // so that typed HTML is not live there: docs/architecture/invariants.md#inv-59--the-md-projects-human-half-is-frozen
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
      lines.push("**" + mdWords(c.location) + "**" +
                 (c.resolved ? " _(resolved" + (c.resolvedBy ? " by " + mdWords(c.resolvedBy) : "") + ")_" : "") +
                 (c.assignee ? " _(assigned to " + mdWords(c.assignee) + ")_" : "") +
                 " — " + mdWords(c.author) + (c.when ? " · " + c.when : ""));
      lines.push("");
      if (c.quoted) {
        lines.push("> " + mdWords(c.quoted).split(/\r\n|\r|\n/).join("  \n> "));
        lines.push("");
      }
      lines.push((mdWords(commentBodyText(c)) || "_(empty)_").split(/\r\n|\r|\n/).join("  \n"));
      c.replies.forEach(function (rp) {
        lines.push("");
        lines.push("> ↳ **" + mdWords(rp.author) + "**" + (rp.when ? " · " + rp.when : "") + ":  " +
                   (mdWords(commentBodyText(rp)) || "_(empty)_").split(/\r\n|\r|\n/).join("  \n> "));
      });
      lines.push("");
      lines.push("---");
      lines.push("");
    });
  }
}

export function exportMetaLine(facts: ExportFacts): string {
  return exportSummaryParts(facts).concat(facts.date).join(" · ");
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
  const escaped = escapeCommonMark(services.cellOf(html), { scriptCell: true });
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

function mdCellMarkdown(html: unknown, nums: Readonly<Record<string, number>>, services: ExportServices, firstLineInline: boolean): string {
  // why: a cell line starting with "#" would read back as a beat, section or tail heading and end the beat.
  const escaped = mdHardBreaks(markdownWithMarkers(html, nums, services)).replace(/^(\s*)#/gm, "$1\\#");
  return escapeMarkdownBlocks(escaped, firstLineInline);
}

function mdLine(value: unknown): string {
  return String(value == null ? "" : value).replace(/\s*(\r\n|\r|\n)\s*/g, " ").trim();
}

function mdTask(value: unknown): string {
  return mdLine(mdWords(value));
}

function mdBrollTask(r: ShotRecord): string {
  const parts: string[] = [];
  if (r.location) parts.push(mdTask(r.location));
  if (r.owner) parts.push(mdTask(r.owner));
  if (r.props.length) parts.push("Props: " + r.props.map(mdTask).join(", "));
  if (r.flagged) parts.push("**Flagged**");
  if (r.note) parts.push("Note: " + mdWords(r.note).trim().replace(/\r\n|\r|\n/g, "  \n  "));
  return "- [" + (r.shot ? "x" : " ") + "] " + mdTask(r.name) + (parts.length ? " — " + parts.join(" · ") : "");
}

function appendExportTail(lines: string[], doc: ExportDocument, services: ExportServices): void {
  const groups = breakdownGroups(doc);
  if (groups.length) {
    lines.push("## Production breakdown");
    lines.push("");
    groups.forEach(function (g) {
      lines.push("### " + g.label + " (" + g.items.length + ")");
      lines.push("");
      const hasPath = g.items.some(r => r.path);
      const columns = ["Item", "Status", "Beats", "Assigned to", "Notes"];
      if (hasPath) columns.push("File path / link");
      lines.push("| " + columns.join(" | ") + " |");
      lines.push("| " + columns.map(() => "---").join(" | ") + " |");
      g.items.forEach(function (r) {
        const cells = [r.name, r.statusLabel, r.beats.join(", "), r.owner || "—", r.notes].map(mdCell);
        if (hasPath) cells.push(r.path ? markdownPathCell(r.path) : "");
        lines.push("| " + cells.join(" | ") + " |");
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
      lines.push("**" + mdWords(g.label) + "**" + (g.start ? " · " + g.start : "") + " · " + g.done + "/" + g.total + " filmed");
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
      lines.push("**" + (c.number ? c.number + " · " : "") + mdWords(c.where) + "**" +
                 (c.resolved ? " _(resolved" + (c.resolvedBy ? " by " + mdWords(c.resolvedBy) : "") + ")_" : "") +
                 (c.assignee ? " _(assigned to " + mdWords(c.assignee) + ")_" : "") +
                 " — " + mdWords(c.author) + (c.when ? " · " + c.when : ""));
      lines.push("");
      if (c.quoted) {
        lines.push("> " + mdCommentLines(c.quoted).join("  \n> "));
        lines.push("");
      }
      lines.push((commentBodyText(c) ? mdCommentLines(commentBodyText(c)) : ["_(empty)_"]).join("  \n"));
      c.replies.forEach(function (rp) {
        lines.push("");
        lines.push("> ↳ **" + mdWords(rp.author) + "**" + (rp.when ? " · " + rp.when : "") + ":  " +
                   (commentBodyText(rp) ? mdCommentLines(commentBodyText(rp)) : ["_(empty)_"]).join("  \n> "));
      });
      lines.push("");
      lines.push("---");
      lines.push("");
    });
  }
}

// why: a comment is plain text, so what CommonMark would take for markup, a heading or a definition is escaped.
function mdCommentLines(text: string): string[] {
  const escaped = toCommonMark(escapeCommonMark([{ text: text, marks: {} }]));
  return escaped.replace(/\x60/g, "\\\x60").replace(/\[image\\\](?!\()/g, "[image]").replace(/\]:/g, "\\]:").split("\n")
    .map(line => line.replace(/^[ \t]*(?=#|(?:=+|-+)[ \t]*$|-(?:[ \t]*-)+[ \t]*$)/, "\\"));
}

function markdownPathCell(path: string): string {
  const fence = "`".repeat(1 + Math.max(0, ...(path.match(/`+/g) ?? []).map(run => run.length)));
  return fence + " " + mdTableText(path) + " " + fence;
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
  let metaAt = -1;
  lines.push("# " + (escapeMarkdownName(mdLine(facts.title)) || "Untitled Script"));
  lines.push("");
  if (!doc.beats.length) {
    lines.push("_No beats yet._");
    lines.push("");
  } else {
    metaAt = lines.length;
    lines.push("_" + exportMetaLine(facts) + "_");
    lines.push("");
  }
  (limit ? doc.beats.slice(0, limit) : doc.beats).forEach(function (row, i) {
    const heading = headings.get(i);
    if (heading) lines.push("## " + escapeMarkdownName(heading.name) + " · " + heading.total, "");
    const f = beats[i];
    if (!f) throw new Error("Missing scene facts");
    lines.push("### Beat " + f.number + " · " + f.start);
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
      lines.push(videoLineMarkdown(l));
    });
    if (vlinks.length) lines.push("");
    const vlines = mdCellMarkdown(row.visualText, nums, services, true).split("\n");
    // why: the reader ends the Visual at a line that trims to nothing and skips media-like lines before it,
    // so neither is left to it.
    const vmd = vlines.map((l, i) => (i && !l.trim() ? (l && vlines[i + 1] ? l.slice(0, -2) : l) + "\\" : l)).join("\n");
    // why: HTML emphasis renders the same line without looking like the reader's Visual label.
    const amd = mdCellMarkdown(row.audioText, nums, services, false).replace(MD_VISUAL_LEAD_RE, match =>
      match.replace("*Visual —*", "<em>Visual —</em>"));
    if (vmd) {
      lines.push("*Visual —* " + vmd);
      lines.push("");
    } else if (MD_BEAT_MEDIA_RE.test((amd.split("\n")[0] as string).trim())) {
      lines.push("*Visual —*");
      lines.push("");
    }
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
  return metaAt < 0 ? lines.join("\n") : signStackedMarkdown(lines, metaAt);
}

function mdRichTableCell(md: string): string {
  return String(md || "").replace(/\|/g, "\\|").replace(/\r\n|\r|\n/g, "<br>");
}

function mdExportTableCell(html: unknown, services: ExportServices): string {
  return mdRichTableCell(toCommonMark(escapeCommonMark(services.cellOf(html), { scriptCell: true }), { keepEdgeSpaces: true }));
}

function dataUrlOf(pic: { mime: string; bytes: Uint8Array }): string {
  return "data:" + pic.mime + ";base64," + base64Encode(pic.bytes);
}

interface VisualCell { readonly media: readonly string[]; readonly text: string; readonly listed: boolean }

function mdExportVisual(row: Row, number: string, assets: ExportAssets | null, services: ExportServices): VisualCell {
  const image = assets ? capturedRowDataUrl(assets, row) : rowImageDataUrl(row);
  const picture = (label: string, data: string) => "![visual " + label + "for beat " + number + "](" + data + ")";
  const first = image ? picture("", image) : null;
  const media: string[] = [];
  const primary = rowImage(row);
  rowSlots(row).forEach(function (slot, k) {
    if (k === 0 && primary) {
      if (first) media.push(first);
    } else if (slot.ref) {
      const pic = assets && capturedPicture(assets, slot.ref);
      if (pic) media.push(picture(k ? k + 1 + " " : "", dataUrlOf(pic)));
    }
    slot.links.forEach(function (l) { media.push(mdRichTableCell(videoLineMarkdown(l))); });
  });
  const listed = media.length !== (first ? 1 : 0) || (!!first && media[0] !== first);
  return { media, text: mdExportTableCell(row.visualText, services), listed };
}

function mdVisualCellText(cell: VisualCell, listsMedia: boolean): string {
  // why: typed words the reader would take for a media line are kept apart from the media by an empty comment.
  const text = !listsMedia || takeRowMedia(cell.text).visualText === cell.text ? cell.text : MEDIA_END_MARK + cell.text;
  return cell.media.concat(text || []).join("<br>");
}

function capturedRowDataUrl(assets: ExportAssets, row: Row): string | null {
  const img = rowImage(row);
  if (!img) return null;
  if (img.dataUrl) return img.dataUrl;
  const pic = capturedPicture(assets, img.ref);
  return pic ? dataUrlOf(pic) : null;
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
  let metaAt = -1;
  lines.push(markdownTitleLine(exporting ? escapeMarkdownName(s.title) : s.title));
  lines.push("");
  if (exporting && s.rows.length) {
    metaAt = lines.length;
    lines.push("_" + exportMetaLine(exportFacts(doc, services)) + "_");
    lines.push("");
  }
  if (!s.rows.length) {
    lines.push(exporting ? "_No beats yet._" : "_No rows yet._");
  } else if (exporting) {
    const beats = beatFacts(doc, services);
    const headings = new Map(scriptSceneFacts(doc, beats).map(group => [group.start, group]));
    const shown = limit ? s.rows.slice(0, limit) : s.rows;
    const visuals = shown.map(function (row, i) { return mdExportVisual(row, beats[i]?.number ?? "", assets, services); });
    const listsMedia = visuals.some(cell => cell.listed);
    if (listsMedia) lines[metaAt] = (lines[metaAt] as string).replace(/_$/, () => MEDIA_LINES_MARK + "_");
    shown.forEach(function (row, i) {
      const heading = headings.get(i);
      if (heading) lines.push("", "## " + escapeMarkdownName(heading.name) + " · " + heading.total, "");
      if (i === 0 || heading) lines.push("| # | Start | Status | Visual | Audio | Read |", "| --- | --- | --- | --- | --- | --- |");
      const f = beats[i];
      if (!f) throw new Error("Missing scene facts");
      lines.push("| " + [f.number, f.start, f.status.label].join(" | ") + " | " +
                 mdVisualCellText(visuals[i] as VisualCell, listsMedia) + " | " +
                 mdExportTableCell(row.audioText, services) + " | " + mdReadCell(f) + " |");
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
  return metaAt < 0 ? lines.join("\n") : signTableMarkdown(lines, metaAt);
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
      const path = r.path && sendableAssetPath(r.path);
      if (path) lines.push("    File path / link: " + path);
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
