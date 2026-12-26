import { escapeHtml, safeHref } from "../../core/document/text-policy.ts";
import { base64Encode } from "../../core/document/media.ts";
import { sniffImageMime } from "../../../shared/blob-policy.ts";
import type { ExportPicture } from "../../application/export/assets.ts";
import { PRINT_COLORS, footerTitle } from "./export-kit.ts";
import { pictureDamaged } from "./damaged-picture.ts";

export interface PrintSection {
  id: string;
  title: string;
  html: string;
}

export function printLink(label: string, href: unknown): string {
  const safe = safeHref(href);
  return safe ? `<a href="${escapeHtml(safe)}" rel="noreferrer noopener">${escapeHtml(label)}</a>` : escapeHtml(label);
}

export function printPicture(picture: ExportPicture | null, alt: string): string {
  const mime: unknown = picture && sniffImageMime(picture.bytes);
  if (!picture || (mime !== "image/png" && mime !== "image/jpeg" && mime !== "image/webp" && mime !== "image/gif")) {
    return '<span class="image-unavailable">[image unavailable]</span>';
  }
  // why: a picture with no source never loads, so both print routes give it the box and the count of one that failed
  if (pictureDamaged(picture.bytes)) return `<img alt="${escapeHtml(alt)}">`;
  return `<img src="data:${mime};base64,${base64Encode(picture.bytes)}" alt="${escapeHtml(alt)}">`;
}

function cssText(text: string): string {
  return Array.from(text, (char) => "\\" + char.codePointAt(0)?.toString(16) + " ").join("");
}

export function buildPrintPage(name: string, sections: readonly PrintSection[], suffix = ""): string {
  const c = PRINT_COLORS;
  const title = name + suffix;
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer"><title>${escapeHtml(title)}</title>
<style>
@page { size: letter; margin: 0.6in;
  @bottom-left { content: "${cssText(footerTitle(name, suffix))}"; font: 8pt sans-serif; color: #${c.faint}; max-width: 65%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 8pt sans-serif; color: #${c.faint}; }
}
* { box-sizing: border-box; }
html { color: #${c.text}; background: white; font: 10pt/1.4 system-ui, sans-serif; }
body { margin: 0; }
main { max-width: 7.3in; margin: auto; }
h1 { font-size: 22pt; margin: 0 0 4pt; }
h2 { font-size: 16pt; margin: 0 0 6pt; }
h1, h2 { text-wrap: balance; }
h1, h2, h3, thead { break-after: avoid; }
p { margin: 0 0 8pt; }
section + section { break-before: page; }
section, article, td, p { overflow-wrap: anywhere; }
table { border-collapse: collapse; table-layout: fixed; width: 100%; font-variant-numeric: tabular-nums; }
tr { break-inside: avoid; }
thead { display: table-header-group; }
th { text-align: start; color: #${c.dim}; font-size: 8pt; }
th, td { vertical-align: top; padding: 8pt 5pt; border-bottom: 0.5pt solid #${c.border}; }
thead tr:first-child th { padding-block: 5pt; background: #${c.surface2}; border-bottom: 1pt solid #${c.borderStrong}; }
thead tr:first-child .visual-head { background: #${c.visualSoft}; }
thead tr:first-child .audio-head { background: #${c.audioSoft}; }
.script-table :is(th, td):nth-child(3) { border-left: 0.5pt solid #${c.border}; }
.script-table :is(th, td):nth-child(4) { text-align: right; }
.packing-table :is(th, td):nth-child(-n+2), .shot-table :is(th, td):first-child:not([colspan]) { text-align: center; padding-inline: 2pt; }
img { display: block; max-width: 100%; max-height: 6in; width: auto; height: auto; object-fit: contain; break-inside: avoid; margin: 0 0 6pt; }
a { color: #${c.visual}; text-decoration: underline; }
.print-meta, .image-unavailable { color: #${c.faint}; }
.picture-unavailable { display: flex; align-items: center; justify-content: center; width: 100%; aspect-ratio: 16 / 9; max-height: 6in; margin: 0 0 6pt;
  border: 0.75pt dashed #${c.faint}; color: #${c.faint}; font-size: 8pt; break-inside: avoid; }
.comment .picture-unavailable { width: 60%; max-height: 3.6in; }
.print-text { white-space: pre-wrap; }
.scene-number { font-size: 12pt; }
.script-table + .script-table { margin-top: 8pt; }
.script-section th { font-size: 11pt; color: #${c.text}; border-top: 1pt solid #${c.border}; break-after: avoid; }
.script-section-total { float: right; margin-left: 12pt; font-weight: normal; white-space: nowrap; }
.scene-meta { display: block; font-size: 7pt; color: #${c.dim}; }
.read-set { border: 0.5pt solid #${c.borderStrong}; border-radius: 2pt; padding: 2pt; }
.visual-head { color: #${c.visual}; }
.audio-head, .comment-marker { color: #${c.audio}; }
.direction { color: #${c.faint}; }
.cue { color: #AB413E; font-size: 85%; }
.tag { text-decoration: underline; }
.broll { color: #${c.broll}; border: 0.5pt solid; border-radius: 2pt; padding: 0 2pt; font-size: 85%; }
.comment-anchor { text-decoration: underline dotted #${c.audio}; text-underline-offset: 3pt; }
.comment-marker { font-size: 7pt; vertical-align: super; }
.comment { margin: 12pt 0; }
.comment h3 { font-size: 10pt; margin-bottom: 3pt; }
.comment blockquote { margin: 4pt 12pt; color: #${c.dim}; }
.reply { margin: 8pt 0 8pt 14pt; }
.comment img { max-width: 60%; max-height: 3.6in; }
.category-dot { display: inline-block; width: 0.6em; height: 0.6em; border-radius: 50%; margin-right: 0.4em; }
.list-detail { font-size: 8pt; margin-top: 4pt; color: #${c.dim}; }
.broll-label, .list-checkbox.checked { color: #${c.broll}; }
.list-checkbox { display: inline-block; width: 12pt; height: 12pt; border: 0.8pt solid #${c.faint}; font: bold 9pt/10pt sans-serif; text-align: center; }
.packing-key { display: flex; align-items: baseline; flex-wrap: wrap; gap: 8pt; font-size: 8pt; margin-bottom: 10pt; break-after: avoid; }
.packing-key > span + span { border: 0.5pt solid #${c.faint}; padding: 1pt 3pt; }
.packing-status { display: flex; gap: 1pt; margin: 3pt 0; }
.packing-status > span { flex: 1; height: 5pt; border: 0.5pt solid #${c.faint}; }
.packing-status .filled { background: #${c.audio}; }
.packing-status.have .filled { background: #${c.dim}; }
.packing-status.returned .filled { background: #${c.faint}; }
.packing-signatures { break-inside: avoid; margin-top: 30pt; }
.packing-signatures p { display: flex; gap: 8pt; align-items: baseline; margin-bottom: 18pt; }
.signature-line { flex: 1; border-bottom: 0.75pt solid #${c.borderStrong}; }
.list-group th { font-size: 10pt; color: #${c.text}; padding-block: 12pt 4pt; border-bottom-color: #${c.borderStrong}; break-after: avoid; }
.status-mark { display: inline-block; width: 6pt; height: 6pt; border: 0.75pt solid #${c.faint}; border-radius: 50%; margin-right: 4pt; }
.status-mark.sourcing { overflow: hidden; }
.status-mark.sourcing::before { content: ""; display: block; width: 50%; height: 100%; background: #${c.audio}; }
.status-mark.have { background: #${c.text}; }
.status-mark.returned { border-style: double; }
.shot-table { font-size: 8pt; }
.shot-table th { font-size: 7pt; }
.shot-done > td { background: #e6e6e6; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
.shot-table .shot-done > td:nth-child(3) { color: #${c.faint}; }
.shot-flag { color: #C4302A; }
.shot-done .comment-marker { color: #985500; }
.shot-done .shot-flag { color: #BE2F29; }
.writing-lines { min-height: 24pt; }
.writing-lines > span { display: block; height: 8mm; border-bottom: 0.5pt solid #${c.borderStrong}; }
@page shot-list { size: letter landscape; }
@media print { section:has(.shot-list) { page: shot-list; } }
@media screen { body { padding: 24px; } }
@media print { html { print-color-adjust: exact; -webkit-print-color-adjust: exact; } main { max-width: none; } }
</style><template id="picture-unavailable"><span class="picture-unavailable">Picture unavailable</span></template></head><body><main>${sections.map((section) =>
    `<section id="${escapeHtml(section.id)}" aria-label="${escapeHtml(section.title)}">${section.html}</section>`).join("")}</main></body></html>`;
}
