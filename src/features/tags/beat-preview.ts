import { rowImage } from "../../core/document/media.ts";
import { escapeHtml, storedImageHtml } from "../../core/document/text-policy.ts";
import type { DocumentRow } from "../../core/document/validated.ts";
import { toHtml } from "../../core/text/html.ts";
import type { Marks, Run } from "../../core/text/runs.ts";
import type { TagSheetPorts } from "./ports.ts";

export interface BeatPreview {
  readonly row: DocumentRow;
  readonly label: string;
  readonly at: number;
  readonly total: number;
}

function previewRun(run: Run): Run {
  const marks: Marks = { ...run.marks };
  delete marks.cmt;
  return run.atom === "broll" ? { text: run.text, marks: { ...marks, b: true } } : { ...run, marks };
}

function cellHtml(text: TagSheetPorts["text"], html: unknown): string {
  // why: .tag-anchor opens the Production panel on press anywhere in the page; .tag-sample only looks like a tag.
  return toHtml(text.scriptCellOf(html).map(run => previewRun(run as Run)))
    .replaceAll('<span class="tag-anchor"', '<span class="tag-sample"');
}

function columnHtml(kind: "visual" | "audio", label: string, body: string): string {
  return '<div class="beat-col" data-beat-col="' + kind + '"><span class="beat-col-lbl">' + label + '</span>' +
    '<div class="beat-col-text">' + (body || '<span class="beat-col-none">Empty</span>') + '</div></div>';
}

export function beatPreviewHtml(text: TagSheetPorts["text"], beat: BeatPreview): string {
  const picture = rowImage(beat.row)?.ref;
  return '<section class="fld beat-preview" aria-label="' + escapeHtml("Beat " + beat.label) + '"><div class="beat-head">' +
    '<span class="fld-lbl">' + escapeHtml("Beat " + beat.label) + '</span>' +
    (beat.total > 1
      ? '<span class="beat-steps"><button type="button" class="tag-quiet-btn" data-act="beat-prev" aria-label="Previous beat" title="Previous beat">‹</button>' +
        '<span aria-live="polite">' + (beat.at + 1) + ' of ' + beat.total + '</span>' +
        '<button type="button" class="tag-quiet-btn" data-act="beat-next" aria-label="Next beat" title="Next beat">›</button></span>'
      : "") +
    '</div><div class="beat-cols">' +
    columnHtml("visual", "Visual", cellHtml(text, beat.row.visualText) + (picture ? storedImageHtml(picture) : "")) +
    columnHtml("audio", "Audio", cellHtml(text, beat.row.audioText)) +
    '</div></section>';
}