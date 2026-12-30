import type { ExportCardDecl, ExportProduct, ExportRegistry, ExporterDecl } from "../../application/export/registry.ts";
import type { ExportAssets } from "../../application/export/assets.ts";
import type { ExportDocument } from "../../core/document/export-document.ts";
import type { ExportPrintRequest } from "../../application/export/print-dialog.ts";
import { strBytes } from "../../adapters/formats/bytes.ts";
import { zipWrite } from "../../adapters/formats/zip.ts";
import { tagCategory } from "../../core/production/looks.ts";
import { preferences } from "./preferences-owner.ts";
import { exportServices } from "../../application/export/services.ts";
import type { ShotListSelection } from "../../application/preferences/broll-view.ts";
import { exportBrollBeats, exportComments, exportDay, exportFacts } from "../../adapters/formats/export-kit.ts";
import {
  exportMetaLine,
  htmlToPlainScript,
  markdownExportImages,
  toMarkdownDoc,
  toMarkdownTableDoc
} from "../../adapters/formats/export-text.ts";
import {
  buildDocx,
  buildNarrationDocx,
  buildNarrationText,
  narrationRows
} from "../../adapters/formats/docx.ts";
import { buildBreakdownCsv, buildBrollCsv, buildCsv } from "../../adapters/formats/csv.ts";
import { buildBreakdownXlsx, buildBrollXlsx, buildScriptXlsx } from "../../adapters/formats/xlsx.ts";
import { buildBreakdownPrintPage, buildPackingListPrintPage, buildScriptWithListsPrintPage, buildShotListPrintPage } from "../../adapters/formats/list-print.ts";
import { buildSplitpageCopy } from "../../adapters/formats/project-file.ts";
import { exportFilesText } from "../../features/gallery/video-bundles.ts";
import { presence } from "./ports/desktop-presence.ts";
import { captureExportDocument } from "./export-capture.ts";
import { exportFilesPlan } from "./gallery.ts";
import { fileHome } from "./location-owner.ts";
import { morePictureRefs } from "../../core/document/gallery.ts";
import { rowImage } from "../../core/document/media.ts";
import { refsIn, scriptRefsIn } from "../../../shared/blob-policy.ts";

export interface ExportBuild extends ExportPrintRequest {
  readonly ports: { readonly standaloneHtml: (doc: ExportDocument, meta: { title: string; description: string }, assets: ExportAssets) => string };
}

type BuiltInExporter = ExporterDecl<ExportBuild, ExportDocument>;

const documentPictures = (doc: ExportDocument) => refsIn(doc.document);
const sharePictures = (doc: ExportDocument) => scriptRefsIn(doc.document);
const primaryPictures = (doc: ExportDocument) => doc.beats.flatMap(row => rowImage(row)?.ref?.sha256 ?? []);
const galleryPictures = (doc: ExportDocument) => [...primaryPictures(doc), ...doc.beats.flatMap(row => morePictureRefs(row).map(ref => ref.sha256))];
function leftOut(refs: readonly string[], assets: ExportAssets) {
  const missing = new Set(assets.missing);
  return { imagesLeftOut: [...new Set(refs)].filter(sha => missing.has(sha)).length };
}

function scriptPictures(doc: ExportDocument) {
  const comments = exportComments(doc, { pieces: true }, exportServices());
  const pieces = comments.flatMap(comment => [comment, ...comment.replies]).flatMap(body => body.pieces ?? []);
  return [...galleryPictures(doc), ...pieces.flatMap(piece => piece.image ?? [])];
}

export function narrationIncludesDirections(): boolean {
  return preferences().exportDirections();
}

export function setNarrationIncludesDirections(on: boolean): void {
  preferences().setExportDirections(on);
}

function suffixed(suffix: string): (base: string) => string {
  return (base) => base + suffix;
}

function product(data: string | Uint8Array): ExportProduct {
  return { data: data };
}

function workbook(build: (onCut: () => void) => Uint8Array): ExportProduct {
  let cellsCut = 0;
  const data = build(() => { cellsCut += 1; });
  return cellsCut ? { data, diagnostics: { imagesLeftOut: 0, cellsCut } } : { data };
}

function packingLabel(catId: string): string {
  const cat = tagCategory(catId);
  return cat ? cat.label : catId;
}

function packingReason(catId: string): (doc: ExportDocument) => string {
  return (doc) => {
    const has = doc.production.some((e) => e.catId === catId);
    return has ? "" : "Nothing tagged " + packingLabel(catId) + " yet — nothing to pack";
  };
}

function printCategories(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) && value.every((cat) => typeof cat === "string") ? value as readonly string[] : undefined;
}

function narrationReason(doc: ExportDocument): string {
  return narrationRows(doc, { directions: narrationIncludesDirections() }).length
    ? "" : "The Audio column is empty — there is no narration yet";
}

function brollReason(doc: ExportDocument): string {
  return exportBrollBeats(doc, exportServices()).length ? "" : "No b-roll yet — start a Visual line with \"B-roll:\"";
}

let includeScriptFiles = false;

function scriptFilesOffered(): boolean {
  return presence.running();
}

function withScriptFiles(): boolean {
  return includeScriptFiles && scriptFilesOffered();
}

async function scriptFilesDetail(): Promise<string> {
  const body = JSON.stringify(captureExportDocument().document);
  const home = fileHome();
  const plan = await exportFilesPlan(body, home ? home.handle || null : null);
  return plan ? exportFilesText(plan) : "";
}

const CARDS: readonly ExportCardDecl[] = [
  { id: "pdf", group: "whole", name: "PDF", ext: ".pdf", icon: "i-file",
    purpose: "To print, or to send someone to read", pictures: true, extras: true },
  { id: "docx", group: "whole", name: "Word", ext: ".docx", icon: "i-file",
    purpose: "To keep writing in Word or Google Docs", pictures: true, extras: true },
  { id: "md", group: "whole", name: "Markdown", ext: ".md", icon: "i-file",
    purpose: "Plain text that reads anywhere", pictures: true, extras: true, option: "Shape" },
  { id: "csv", group: "whole", name: "Spreadsheet", ext: ".xlsx / .csv", icon: "i-file",
    purpose: "A row per beat, for Excel, Sheets or Numbers", option: "Format" },
  { id: "html", group: "whole", name: "SplitShare", ext: ".html", icon: "i-globe",
    purpose: "The script and the whole app in one file. Any device, nothing to install", pictures: true },
  { id: "splitpage", group: "whole", name: "Splitpage script", ext: ".splitpage", icon: "i-file",
    purpose: "A copy of the script to open in Splitpage, with its files if you like", pictures: true,
    toggle: { id: "files", label: "Include the script's files, as one .zip", on: () => includeScriptFiles,
              set: (on) => { includeScriptFiles = on; }, offered: scriptFilesOffered, detail: scriptFilesDetail } },
  { id: "narration", group: "part", name: "Narration only", ext: ".docx / .txt", icon: "i-mic",
    purpose: "The Audio column, for a voice artist", option: "Format",
    toggle: { id: "directions", label: "Include stage directions",
              on: narrationIncludesDirections, set: setNarrationIncludesDirections } },
  { id: "breakdown", group: "part", name: "Breakdown", ext: ".xlsx / .csv", icon: "i-tag",
    purpose: "Every tagged item, its status and owner", option: "Format" },
  { id: "packing", group: "part", name: "Packing list", ext: ".pdf", icon: "i-box",
    purpose: "A checklist for the shoot: out, back, and signed off", option: "List" },
  { id: "broll", group: "part", name: "B-roll shot list", ext: ".pdf / .xlsx / .csv", icon: "i-camera",
    purpose: "Every shot, with props, flags and room for notes", option: "Format" }
];

const EXPORTERS: readonly BuiltInExporter[] = [
  { id: "pdf", action: "export-pdf", card: "pdf", name: "PDF", menuLabel: "PDF (.pdf)", pictureRefs: scriptPictures,
    words: "pdf print", fileName: suffixed(".pdf"),
    printPage: (ctx) => buildScriptWithListsPrintPage({ doc: ctx.doc, assets: ctx.assets, services: exportServices() }) },
  { id: "docx", action: "export-docx", card: "docx", name: "Word", menuLabel: "Word (.docx)", pictureRefs: scriptPictures,
    words: "word docx document google docs", writeback: true, fileName: suffixed(".docx"), leftOutInDialog: true,
    build: (ctx) => ({ data: buildDocx(ctx.doc, ctx.assets), diagnostics: leftOut(scriptPictures(ctx.doc), ctx.assets) }) },
  { id: "md", action: "export-md", card: "md", choice: { value: "stacked", label: "Stacked" }, pictureRefs: galleryPictures,
    name: "Markdown", menuLabel: "Markdown (.md)", words: "markdown md text stacked",
    writeback: true, bundlesPictures: true, leftOutInDialog: true,
    fileName: (base, opts) => opts && opts.imageBundle ? base + " (with images).zip" : base + ".md",
    build: (ctx, base) => {
      const diagnostics = leftOut(galleryPictures(ctx.doc), ctx.assets);
      if (ctx.options.allowImageBundle) {
        const images = markdownExportImages(ctx.doc, ctx.assets);
        if (images.length) {
          const entries: { name: string; data: Uint8Array }[] = [{ name: base + ".md", data: strBytes(toMarkdownDoc(ctx.doc, { assets: ctx.assets }, exportServices())) }];
          images.forEach((img: { path: string; bytes: Uint8Array }) => { entries.push({ name: img.path, data: img.bytes }); });
          return { data: zipWrite(entries, exportDay(ctx.doc)), imageBundle: true, diagnostics };
        }
      }
      return { data: toMarkdownDoc(ctx.doc, { assets: ctx.assets }, exportServices()), diagnostics };
    } },
  { id: "md-table", action: "export-md-table", card: "md", choice: { value: "table", label: "Two columns" }, pictureRefs: galleryPictures,
    name: "Markdown, two columns", menuLabel: "Markdown, two columns (.md)", leftOutInDialog: true,
    words: "markdown md table two columns side by side", fileName: suffixed(" - two column.md"),
    build: (ctx) => ({ data: toMarkdownTableDoc(ctx.doc, { export: true, assets: ctx.assets }, exportServices()),
      diagnostics: leftOut(galleryPictures(ctx.doc), ctx.assets) }) },
  { id: "xlsx", action: "export-xlsx", card: "csv", choice: { value: "xlsx", label: "Excel (.xlsx)" },
    name: "Excel", menuLabel: "Spreadsheet (.xlsx)",
    words: "excel xlsx spreadsheet workbook sheets numbers table", fileName: suffixed(".xlsx"),
    build: (ctx) => workbook(onCut => buildScriptXlsx(ctx.doc, exportServices(), onCut)) },
  { id: "csv", action: "export-csv", card: "csv", choice: { value: "csv", label: "CSV (.csv)" },
    name: "CSV", menuLabel: "Spreadsheet (.csv)", words: "spreadsheet csv excel sheets table",
    writeback: true, fileName: suffixed(".csv"),
    build: (ctx) => product(buildCsv(ctx.doc, exportServices())) },
  { id: "html", action: "export-html", card: "html", name: "SplitShare", menuLabel: "SplitShare (.html)", pictureRefs: sharePictures,
    words: "splitshare share standalone page html web browser send any device app",
    fileName: suffixed(" - SplitShare.html"),
    build: (ctx) => {
      return {
        data: ctx.ports.standaloneHtml(ctx.doc, {
          title: (ctx.doc.title || "Untitled Script") + " — SplitShare",
          description: exportMetaLine(exportFacts(ctx.doc, exportServices()))
        }, ctx.assets),
        diagnostics: leftOut(sharePictures(ctx.doc), ctx.assets)
      };
    } },
  { id: "splitpage", action: "export-splitpage", card: "splitpage", name: "Splitpage script", menuLabel: "Splitpage script (.splitpage)", pictureRefs: documentPictures,
    words: "splitpage script project copy share send zip bundle files videos folder",
    fileName: (base) => withScriptFiles() ? base + " (with files).zip" : base + ".splitpage",
    build: (ctx, base) => {
      const body = buildSplitpageCopy(ctx.doc, undefined, ctx.assets);
      const diagnostics = { imagesLeftOut: ctx.assets.missing.length };
      return ctx.options.files ? { data: body, diagnostics, withFiles: { scriptName: base + ".splitpage" } } : { data: body, diagnostics };
    } },
  { id: "narration-docx", action: "export-narration-docx", card: "narration",
    choice: { value: "docx", label: "Word (.docx)" }, name: "Narration (.docx)",
    menuLabel: "Narration only (.docx)", words: "narration voice over voiceover audio artist word docx",
    reason: narrationReason, refusal: "There is no narration to export yet — the Audio column is empty.",
    fileName: suffixed(" - narration.docx"),
    build: (ctx) => product(buildNarrationDocx(ctx.doc, { directions: ctx.options.directions })) },
  { id: "narration-txt", action: "export-narration-txt", card: "narration",
    choice: { value: "txt", label: "Plain text (.txt)" }, name: "Narration (.txt)",
    menuLabel: "Narration only (.txt)", words: "narration voice over voiceover audio artist text txt",
    reason: narrationReason, refusal: "There is no narration to export yet — the Audio column is empty.",
    fileName: suffixed(" - narration.txt"),
    build: (ctx) => product(buildNarrationText(ctx.doc, { directions: ctx.options.directions })) },
  { id: "breakdown xlsx", action: "export-breakdown-xlsx", card: "breakdown",
    choice: { value: "xlsx", label: "Excel (.xlsx)" }, name: "Breakdown (Excel)",
    menuLabel: "Breakdown (.xlsx)",
    words: "breakdown excel xlsx spreadsheet workbook tags props locations cast list",
    fileName: suffixed(" - breakdown.xlsx"),
    build: (ctx) => workbook(onCut => buildBreakdownXlsx(ctx.doc, exportServices(), onCut)) },
  { id: "breakdown", action: "export-breakdown", card: "breakdown",
    choice: { value: "csv", label: "CSV (.csv)" }, name: "Breakdown (.csv)", menuLabel: "Breakdown (.csv)",
    words: "breakdown csv tags props locations cast list", fileName: suffixed(" - breakdown.csv"),
    build: (ctx) => product(buildBreakdownCsv(ctx.doc, exportServices())) },
  { id: "breakdown pdf", fileName: suffixed(" - breakdown.pdf"),
    printPage: (ctx) => buildBreakdownPrintPage({ doc: ctx.doc, services: exportServices() }, printCategories(ctx.options["categories"])) },
  { id: "packing-gear", action: "export-packing-gear", card: "packing",
    choice: { value: "gear", label: "Gear" }, name: "Gear packing list", menuLabel: "Gear packing list (.pdf)",
    words: "packing list checklist gear equipment kit pdf", reason: packingReason("gear"),
    fileName: (base) => base + " - " + packingLabel("gear") + " packing list.pdf",
    printPage: (ctx) => buildPackingListPrintPage({ doc: ctx.doc, services: exportServices() }, "gear") },
  { id: "packing-prop", action: "export-packing-prop", card: "packing",
    choice: { value: "prop", label: "Props" }, name: "Props packing list", menuLabel: "Props packing list (.pdf)",
    words: "packing list checklist props prop pdf", reason: packingReason("prop"),
    fileName: (base) => base + " - " + packingLabel("prop") + " packing list.pdf",
    printPage: (ctx) => buildPackingListPrintPage({ doc: ctx.doc, services: exportServices() }, "prop") },
  { id: "b-roll pdf", action: "export-broll-pdf", card: "broll", choice: { value: "pdf", label: "PDF" },
    name: "B-roll shot list", menuLabel: "B-roll shot list (.pdf)",
    words: "b-roll broll shot list shots second unit print pdf landscape",
    reason: brollReason, refusal: "There is no b-roll to export yet — start a Visual line with B-roll:",
    defaults: { brollView: { filter: "all", group: "scene" } },
    fileName: suffixed(" - b-roll shot list.pdf"),
    printPage: (ctx) => buildShotListPrintPage({ doc: ctx.doc, services: exportServices() }, ctx.options.brollView,
      ctx.options.brollShown as ShotListSelection | undefined) },
  { id: "b-roll xlsx", action: "export-broll-xlsx", card: "broll", choice: { value: "xlsx", label: "Excel (.xlsx)" },
    name: "B-roll shot list (Excel)", menuLabel: "B-roll shot list (.xlsx)",
    words: "b-roll broll shot list shots excel xlsx spreadsheet workbook sheets",
    reason: brollReason, refusal: "There is no b-roll to export yet — start a Visual line with B-roll:",
    fileName: suffixed(" - b-roll shot list.xlsx"),
    build: (ctx) => workbook(onCut => buildBrollXlsx(ctx.doc, exportServices(), onCut)) },
  { id: "b-roll csv", action: "export-broll-csv", card: "broll", choice: { value: "csv", label: "CSV (.csv)" },
    name: "B-roll shot list (.csv)", menuLabel: "B-roll shot list (.csv)",
    words: "b-roll broll shot list shots spreadsheet csv excel sheets",
    reason: brollReason, refusal: "There is no b-roll to export yet — start a Visual line with B-roll:",
    fileName: suffixed(" - b-roll shot list.csv"),
    build: (ctx) => product(buildBrollCsv(ctx.doc, exportServices())) },
  { id: "txt", writeback: true, fileName: suffixed(".txt"),
    build: (ctx) => product(htmlToPlainScript(ctx.doc, exportServices())) }
];

export function registerBuiltInExporters(registry: ExportRegistry): () => void {
  const drops: (() => void)[] = [];
  CARDS.forEach((card) => { drops.push(registry.defineCard(card)); });
  EXPORTERS.forEach((exporter) => { drops.push(registry.register(exporter as ExporterDecl)); });
  return () => {
    while (drops.length) drops.pop()?.();
  };
}
