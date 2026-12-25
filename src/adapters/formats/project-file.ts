import type { AfterProjectRead, InertElement, OpenedProjectState, ProjectFileServices, ProjectReadAdmission } from "../../application/formats/project-file-services.ts";
import { projectFileServices } from "../../application/formats/project-file-services.ts";
import type { ExportAssets } from "../../application/export/assets.ts";
import type { GalleryOverflow, ReportGalleryOverflow } from "../../core/document/gallery.ts";
import type { ExportDocument } from "../../core/document/export-document.ts";
import type { DocumentRow, DocumentTag, ValidatedDocument } from "../../core/document/validated.ts";
import type { PreparedImageLookup } from "../../core/document/media.ts";
import { cloneState } from "../../core/document/clone.ts";
import { normalizeDocumentTitle } from "../../core/document/file-title.ts";
import { docIdEmbeddedIn } from "../../core/document/ids.ts";
import { canonicalSourceJson } from "../../core/document/load-ids.ts";
import { isPlaceCategory, PLACE_CATEGORIES } from "../../core/production/places.ts";
import { keepTags, lostPlaces, moveLostPlaces } from "../../core/production/table-places.ts";
import { toHtml } from "../../core/text/html.ts";
import type { Run } from "../../core/text/runs.ts";
import { exportServices } from "../../application/export/services.ts";
import { legacyMdToHtml, safeImageSrc } from "../../core/document/text-policy.ts";
import { isPlainObject } from "../../core/document/plain-object.ts";
import { fileKindFromName } from "../../../shared/file-names.ts";
import { missingInlineImages, queuePersist, rowImageDataUrl } from "../storage/02c-blobs.ts";
import { inlineExportImages } from "./export-assets.ts";
import { audioDirectionsHtml } from "./audio-import.ts";
import { markdownTitleLine, mdBeatCellSource, toMarkdownTableDoc } from "./export-text.ts";
import { MD_IMAGE_PREFIX_RE } from "./markdown-image.ts";
import { MD_DATA_NOTE, parseMarkdownTable } from "./markdown-table.ts";
import type { MarkdownTableRow } from "./markdown-table.ts";
import { parseSplitpageFile } from "./splitpage-file.ts";
import { internProjectPicture, prepareProjectPictures } from "./project-pictures.ts";

export interface MarkdownProject {
  readonly state: ValidatedDocument;
  readonly docIdEmbedded: boolean;
  readonly table: readonly MarkdownTableRow[];
  readonly title: string | null;
}

type ProjectFileKind = "splitpage" | "html" | "md";

type ParsedProjectFile =
  | (OpenedProjectState & { readonly kind: ProjectFileKind; readonly docIdEmbedded: boolean; readonly rowsDiffer?: true })
  | { readonly error: "unreadable" }
  | { readonly error: "not-splitpage" }
  | { readonly error: "cancelled" };

interface ProjectFileOptions {
  readonly noAsk?: boolean | undefined;
  readonly reading?: (() => boolean) | undefined;
  readonly afterRead?: AfterProjectRead | undefined;
}

interface ReadableFile {
  readonly name: string;
  readonly text: () => Promise<string>;
}

interface CellSource {
  readonly visual: string;
  readonly visualText: string;
  readonly image: string | null;
  readonly audio: string;
}

interface CellEdits {
  readonly visual: boolean;
  readonly audio: boolean;
}

interface TagAttributes {
  readonly attrs: Record<string, string>;
  readonly end: number;
}

const MD_DATA_INFO = "splitpage";
const RAW_TEXT_ELEMENTS: Readonly<Record<string, number>> = Object.freeze({ script: 1, style: 1, textarea: 1, title: 1, xmp: 1, iframe: 1, noembed: 1, noframes: 1 });

function fileStateFor(doc: ExportDocument, services: ProjectFileServices, assets?: ExportAssets): ValidatedDocument {
  const copy = services.migrateRows(cloneState(doc.document));
  inlineExportImages(copy, assets);
  return copy;
}

export function buildSplitpageFile(doc: ExportDocument, services: ProjectFileServices = projectFileServices()): string {
  return JSON.stringify(fileStateFor(doc, services), null, 2);
}

export function buildSplitpageCopy(doc: ExportDocument, services: ProjectFileServices = projectFileServices(), assets?: ExportAssets): string {
  const copy: Partial<ValidatedDocument> = fileStateFor(doc, services, assets);
  delete copy.docId;
  return JSON.stringify(copy, null, 2);
}

export function fileImagesMissing(doc: ExportDocument): string[] {
  return missingInlineImages(doc.document) as string[];
}

function splitpageDataFence(json: string): string {
  let longest = 3;
  const re = /~{3,}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(json)) !== null) {
    if (m[0].length > longest) longest = m[0].length;
  }
  return new Array(Math.max(4, longest + 1) + 1).join("~");
}

export function buildMarkdownProject(doc: ExportDocument, services: ProjectFileServices = projectFileServices()): string {
  const json = buildSplitpageFile(doc, services);
  const fence = splitpageDataFence(json);
  return toMarkdownTableDoc(doc) + "\n" + MD_DATA_NOTE + "\n" +
    fence + MD_DATA_INFO + "\n" + json + "\n" + fence + "\n";
}

function findMarkdownDataBlock(text: unknown): { readonly json: string; readonly before: string } | null {
  const lines = String(text || "").replace(/\r\n|\r/g, "\n").split("\n");
  let openAt = -1, fenceLen = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = /^(~{3,})\s*splitpage\s*$/.exec(lines[i] ?? "");
    if (m) { openAt = i; fenceLen = (m[1] ?? "").length; }
  }
  if (openAt === -1) return null;
  const closeRe = new RegExp("^~{" + fenceLen + ",}\\s*$");
  let closeAt = -1;
  for (let i = openAt + 1; i < lines.length; i++) {
    if (closeRe.test(lines[i] ?? "")) { closeAt = i; break; }
  }
  return {
    json: lines.slice(openAt + 1, closeAt === -1 ? lines.length : closeAt).join("\n"),
    before: lines.slice(0, openAt).join("\n")
  };
}

function readMarkdownContents(text: unknown) {
  const block = findMarkdownDataBlock(text);
  if (!block) return null;
  let parsed: unknown;
  try { parsed = parseSplitpageFile(block.json); } catch { return null; }
  const beatScene = block.before.split(/^##\s/m)[0] ?? "";
  return { raw: parsed, table: parseMarkdownTable(beatScene, { keepEmpty: true }), title: markdownHeadingTitle(block.before) };
}

function migrateMarkdownContents(contents: NonNullable<ReturnType<typeof readMarkdownContents>>, services: ProjectFileServices,
  onGalleryOverflow?: ReportGalleryOverflow, pictures?: PreparedImageLookup): MarkdownProject {
  const { raw, table, title } = contents;
  const docIdEmbedded = docIdEmbeddedIn(raw);
  return {
    state: services.migrateDocument(docIdEmbedded ? raw : JSON.parse(canonicalSourceJson(raw)), { kind: "file" }, onGalleryOverflow, pictures),
    docIdEmbedded, table, title
  };
}

export function parseMarkdownProject(text: unknown, services: ProjectFileServices = projectFileServices(),
  onGalleryOverflow?: ReportGalleryOverflow): MarkdownProject | null {
  const contents = readMarkdownContents(text);
  return contents ? migrateMarkdownContents(contents, services, onGalleryOverflow) : null;
}

function markdownHeadingTitle(text: string): string | null {
  const heading = /^#[ \t]+(.*)$/m.exec(text);
  return heading ? (heading[1] ?? "").trim() : null;
}

function cellRuns(html: string): Run[] {
  return exportServices().fromHtml(html, { media: true });
}

function holdsPlaces(html: string): boolean {
  return PLACE_CATEGORIES.some(cat => html.includes('data-tag-cat="' + cat + '"'));
}

// why: several beats' effects can share their words, so a cell takes back only the effects it already had
function markdownCellToHtml(s: ValidatedDocument, md: unknown, was: string, services: ProjectFileServices): string {
  let html = services.sanitizeHtml(legacyMdToHtml(String(md == null ? "" : md).replace(/\u00A0/g, " ")));
  if (holdsPlaces(was)) html = toHtml(keepTags({ was: cellRuns(was), now: cellRuns(html) }).cell);
  const names = (s.productionTags || []).slice().sort(function (a, b) {
    return String((b as DocumentTag).name || "").length - String((a as DocumentTag).name || "").length;
  });
  names.forEach(function (t) {
    const tag = t as DocumentTag;
    const name = String(tag.name || "").trim();
    if (!name || isPlaceCategory(tag.cat)) return;
    const res = services.tagFieldOccurrences(html, name, tag.cat, name, false);
    if (res.hits) html = res.html;
  });
  return services.sanitizeHtml(html);
}

interface EditedCell {
  readonly row: DocumentRow;
  readonly field: "visualText" | "audioText";
  readonly was: string;
}

function placeMovedEffects(left: readonly string[], edited: readonly EditedCell[], services: ProjectFileServices): void {
  if (!edited.length || ![...left, ...edited.map(cell => cell.was)].some(holdsPlaces)) return;
  const changed = edited.map(cell => ({ was: cellRuns(cell.was), now: cellRuns(cell.row[cell.field] ?? "") }));
  const lost = [...left.flatMap(html => lostPlaces(cellRuns(html))), ...changed.flatMap(cell => keepTags(cell).lost)];
  moveLostPlaces(lost, changed).forEach((cell, at) => {
    const edit = edited[at] as EditedCell;
    if (cell !== changed[at]?.now) edit.row[edit.field] = services.sanitizeHtml(toHtml(cell));
  });
}

function markdownAudioCellToHtml(s: ValidatedDocument, md: unknown, was: string, services: ProjectFileServices): string {
  return audioDirectionsHtml(markdownCellToHtml(s, md, was, services));
}

function applyMarkdownVisualCell(s: ValidatedDocument, row: DocumentRow, md: unknown, services: ProjectFileServices, pictures?: PreparedImageLookup): void {
  let text = String(md == null ? "" : md);
  const m = MD_IMAGE_PREFIX_RE.exec(text);
  const rec = m ? internProjectPicture(safeImageSrc(m[1]) || "", pictures) : null;
  if (rec) queuePersist([rec.sha256]);
  const ref = row["imageRef"] as { readonly sha256?: unknown } | null | undefined;
  const uncarried = !m && ref && !rowImageDataUrl(row);
  delete row["visualImage"];
  if (!uncarried) {
    const was = ref && ref.sha256;
    row["imageRef"] = rec || null;
    if (!rec || rec.sha256 !== was) delete row["imageAnnotation"];
  }
  if (m) text = text.slice(m[0].length);
  row.visualText = markdownCellToHtml(s, text, row.visualText ?? "", services);
}

interface OldRowComparison {
  readonly row: DocumentRow;
  readonly index: number;
  readonly was: CellSource;
  model: CellSource | null;
}

interface TableRowComparison {
  readonly visual: string;
  readonly audio: string;
  readonly imageMatch: RegExpExecArray | null;
  imageLoaded: boolean;
  imageSha: string | null;
  readonly visualAfterImage: string;
  readonly pictures: PreparedImageLookup | undefined;
}

function tableRowComparison(cells: MarkdownTableRow, pictures?: PreparedImageLookup): TableRowComparison {
  const visual = String(cells.visualText == null ? "" : cells.visualText).trim();
  const audio = String(cells.audioText == null ? "" : cells.audioText).trim();
  const imageMatch = MD_IMAGE_PREFIX_RE.exec(visual);
  return {
    visual: visual,
    audio: audio,
    imageMatch: imageMatch,
    imageLoaded: false,
    imageSha: null,
    visualAfterImage: imageMatch ? visual.slice(imageMatch[0].length).trim() : "",
    pictures
  };
}

function tableRowImageSha(entry: TableRowComparison): string | null {
  if (!entry.imageMatch) return null;
  if (!entry.imageLoaded) {
    entry.imageLoaded = true;
    const rec = internProjectPicture(safeImageSrc(entry.imageMatch[1]) || "", entry.pictures);
    entry.imageSha = rec ? rec.sha256 : null;
  }
  return entry.imageSha;
}

function oldRowModelSource(entry: OldRowComparison): CellSource {
  return entry.model || (entry.model = mdBeatCellSource(entry.row, entry.index, true));
}

function visualSourceChanged(tableEntry: TableRowComparison, was: CellSource): boolean {
  if (tableEntry.visual === was.visual) return false;
  if (!tableEntry.imageMatch || !was.image || tableEntry.visualAfterImage !== was.visualText) return true;
  const sha = tableRowImageSha(tableEntry);
  return !sha || sha !== was.image;
}

function comparedCellEdits(oldEntry: OldRowComparison, tableEntry: TableRowComparison): CellEdits {
  const visual = visualSourceChanged(tableEntry, oldEntry.was) && visualSourceChanged(tableEntry, oldRowModelSource(oldEntry));
  const audio = tableEntry.audio !== oldEntry.was.audio && tableEntry.audio !== oldRowModelSource(oldEntry).audio;
  return { visual: visual, audio: audio };
}

function markdownRowsMatch(oldEntry: OldRowComparison, tableEntry: TableRowComparison): boolean {
  if (tableEntry.audio !== oldEntry.was.audio && tableEntry.audio !== oldRowModelSource(oldEntry).audio) return false;
  return !visualSourceChanged(tableEntry, oldEntry.was) || !visualSourceChanged(tableEntry, oldRowModelSource(oldEntry));
}

function matchMarkdownTableRows(
  oldEntries: readonly OldRowComparison[],
  tableEntries: readonly TableRowComparison[]
): number[] {
  const n = oldEntries.length;
  const m = tableEntries.length;
  const matchedOld = new Array<number>(m).fill(-1);
  if (!n || !m) return matchedOld;

  let prefix = 0;
  while (prefix < n && prefix < m && markdownRowsMatch(oldEntries[prefix] as OldRowComparison, tableEntries[prefix] as TableRowComparison)) {
    matchedOld[prefix] = prefix;
    prefix++;
  }
  if (prefix === m || prefix === n) return matchedOld;

  const remOld = n - prefix;
  const remTable = m - prefix;
  const cols = remTable + 1;
  const dp = new Int32Array((remOld + 1) * cols);
  const eq = new Uint8Array(remOld * remTable);

  for (let i = remOld - 1; i >= 0; i--) {
    const oldEntry = oldEntries[prefix + i] as OldRowComparison;
    const rowOff = i * cols;
    const nextRowOff = (i + 1) * cols;
    const eqRowOff = i * remTable;
    for (let j = remTable - 1; j >= 0; j--) {
      if (markdownRowsMatch(oldEntry, tableEntries[prefix + j] as TableRowComparison)) {
        eq[eqRowOff + j] = 1;
        dp[rowOff + j] = (dp[nextRowOff + j + 1] ?? 0) + 1;
      } else {
        const down = dp[nextRowOff + j] ?? 0;
        const right = dp[rowOff + j + 1] ?? 0;
        dp[rowOff + j] = down >= right ? down : right;
      }
    }
  }

  const anchors: (readonly [number, number])[] = [];
  let curO = 0;
  let curT = 0;
  let remaining = dp[0] ?? 0;
  while (remaining > 0) {
    let foundO = -1;
    let foundT = -1;
    for (let t = curT; t < remTable && (dp[curO * cols + t] ?? 0) === remaining; t++) {
      for (let o = curO; o < remOld && (dp[o * cols + t] ?? 0) === remaining; o++) {
        if (eq[o * remTable + t] && (dp[(o + 1) * cols + t + 1] ?? 0) + 1 === remaining) {
          foundO = o;
          foundT = t;
          break;
        }
      }
      if (foundO !== -1) break;
    }
    if (foundO === -1) break;
    anchors.push([prefix + foundO, prefix + foundT]);
    matchedOld[prefix + foundT] = prefix + foundO;
    curO = foundO + 1;
    curT = foundT + 1;
    remaining--;
  }

  let prevOld = prefix - 1;
  let prevTable = prefix - 1;
  for (let a = 0; a <= anchors.length; a++) {
    const anchor = anchors[a];
    const nextOld = anchor ? anchor[0] : n;
    const nextTable = anchor ? anchor[1] : m;
    const gapCount = Math.min(nextOld - prevOld - 1, nextTable - prevTable - 1);
    for (let d = 0; d < gapCount; d++) {
      matchedOld[prevTable + 1 + d] = prevOld + 1 + d;
    }
    prevOld = nextOld;
    prevTable = nextTable;
  }

  return matchedOld;
}

function rowsFromMarkdownTable(s: ValidatedDocument, table: readonly MarkdownTableRow[], services: ProjectFileServices,
  pictures?: PreparedImageLookup): DocumentRow[] {
  if (!table.length) return [];
  const oldEntries: OldRowComparison[] = s.rows.map(function (row, index) {
    return { row: row, index: index, was: mdBeatCellSource(row, index), model: null };
  });
  const tableEntries = table.map(cells => tableRowComparison(cells, pictures));
  const matchedOld = matchMarkdownTableRows(oldEntries, tableEntries), edited: EditedCell[] = [];
  const left = s.rows.flatMap((row, index) => matchedOld.includes(index) ? [] : [row.visualText ?? "", row.audioText ?? ""]);
  const rows = table.map(function (cells, i) {
    const oldIndex = matchedOld[i] ?? -1;
    const oldEntry = oldIndex >= 0 ? (oldEntries[oldIndex] ?? null) : null;
    const row: DocumentRow = oldEntry ? oldEntry.row : { id: "", status: "todo", imageRef: null, updatedAt: "", updatedBy: null };
    const edits: CellEdits = oldEntry ? comparedCellEdits(oldEntry, tableEntries[i] as TableRowComparison) : { visual: true, audio: true };
    if (edits.visual) {
      edited.push({ row, field: "visualText", was: row.visualText ?? "" });
      applyMarkdownVisualCell(s, row, cells.visualText, services, pictures);
    }
    if (edits.audio) {
      edited.push({ row, field: "audioText", was: row.audioText ?? "" });
      row.audioText = markdownAudioCellToHtml(s, cells.audioText, row.audioText ?? "", services);
    }
    return row;
  });
  placeMovedEffects(left, edited, services);
  return rows;
}

export async function applyMarkdownProject(proj: MarkdownProject, opts?: ProjectFileOptions | null,
  services: ProjectFileServices = projectFileServices(), pictures?: PreparedImageLookup, admission?: ProjectReadAdmission): Promise<ValidatedDocument | null> {
  const s = proj.state;
  if (proj.title && proj.title !== markdownHeadingTitle(markdownTitleLine(s.title))) {
    // why: a heading is plain text someone wrote, and under any other origin its words in angle brackets are cut out
    if (/<[^>]*>/.test(proj.title)) s.titleOrigin = "user";
    s.title = normalizeDocumentTitle(proj.title, s.titleOrigin);
  }

  if (proj.table.length === s.rows.length) {
    s.rows = rowsFromMarkdownTable(s, proj.table, services, pictures);
  } else if (!(opts && opts.noAsk)) {
    const choice = await services.askMarkdownRows(s.rows.length, proj.table.length, admission);
    if (choice === "cancelled") return null;
    if (choice === "table") s.rows = rowsFromMarkdownTable(s, proj.table, services, pictures);
  }
  return services.migrateRows(s);
}

function tagAttributes(text: string, from: number): TagAttributes | null {
  const attrs: Record<string, string> = {};
  let i = from;
  const n = text.length;
  while (i < n) {
    while (i < n && /[\t\n\f\r /]/.test(text.charAt(i))) i++;
    if (i >= n) return null;
    if (text[i] === ">") return { attrs: attrs, end: i + 1 };
    const nameStart = i;
    i++;
    while (i < n && !/[\t\n\f\r />=]/.test(text.charAt(i))) i++;
    const name = text.slice(nameStart, i).toLowerCase();
    while (i < n && /[\t\n\f\r ]/.test(text.charAt(i))) i++;
    let value = "";
    if (text[i] === "=") {
      i++;
      while (i < n && /[\t\n\f\r ]/.test(text.charAt(i))) i++;
      const quote = text[i];
      if (quote === "\"" || quote === "'") {
        const close = text.indexOf(quote, i + 1);
        if (close === -1) return null;
        value = text.slice(i + 1, close);
        i = close + 1;
      } else {
        const valueStart = i;
        while (i < n && !/[\t\n\f\r >]/.test(text.charAt(i))) i++;
        value = text.slice(valueStart, i);
      }
    }
    if (!Object.prototype.hasOwnProperty.call(attrs, name)) attrs[name] = value;
  }
  return null;
}

function stateDataScriptText(text: string): string | null {
  const opening = /<(!--|[a-zA-Z][^\t\n\f\r />]*)/g;
  for (let m = opening.exec(text); m; m = opening.exec(text)) {
    if (m[1] === "!--") {
      const commentEnd = text.indexOf("-->", m.index + 4);
      if (commentEnd === -1) return null;
      opening.lastIndex = commentEnd + 3;
      continue;
    }
    const tag = tagAttributes(text, m.index + m[0].length);
    if (!tag) return null;
    const name = (m[1] ?? "").toLowerCase();
    opening.lastIndex = tag.end;
    if (!RAW_TEXT_ELEMENTS[name]) continue;
    const closing = new RegExp("</" + name + "[\\t\\n\\f\\r />]", "ig");
    closing.lastIndex = tag.end;
    const closed = closing.exec(text);
    const contentEnd = closed ? closed.index : text.length;
    if (name === "script" && tag.attrs["id"] === "state-data") return text.slice(tag.end, contentEnd);
    if (!closed) return null;
    opening.lastIndex = contentEnd;
  }
  return null;
}

function stateDataFromRawText(text: string): Record<string, unknown> | null {
  const data = stateDataScriptText(text);
  if (data === null) return null;
  try {
    const parsed: unknown = JSON.parse(data.replace(/\r\n?/g, "\n"));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function parseProjectFileState(file: ReadableFile, opts?: ProjectFileOptions | null, services: ProjectFileServices = projectFileServices()): Promise<ParsedProjectFile | null> {
  const kind = fileKindFromName(file.name);
  if (kind !== "splitpage" && kind !== "md" && kind !== "html") return null;

  let text: string;
  try {
    text = await file.text();
  } catch {
    return { error: "unreadable" };
  }
  if (opts?.reading?.() === false) return null;

  let raw: unknown;
  let contents: ReturnType<typeof readMarkdownContents> = null;
  if (kind === "splitpage") {
    try { raw = parseSplitpageFile(text); }
    catch { return { error: "not-splitpage" }; }
  } else if (kind === "html") {
    raw = stateDataFromRawText(text);
    if (!raw) {
      const dataEl = services.inertBody(text).ownerDocument.getElementById("state-data");
      try { raw = JSON.parse((dataEl as InertElement).textContent as string); }
      catch { return { error: "not-splitpage" }; }
    }
    if (!isPlainObject(raw)) return { error: "not-splitpage" };
  } else {
    try { contents = readMarkdownContents(text); } catch { return null; }
    if (!contents) return null;
    raw = contents.raw;
  }

  const admission = opts?.afterRead ? await opts.afterRead() : undefined;
  if (admission === null) return { error: "cancelled" };
  const reading = () => !admission?.signal.aborted && opts?.reading?.() !== false;
  if (!reading()) return null;
  const embedded = docIdEmbeddedIn(raw);

  const galleryOverflow: GalleryOverflow[] = [];
  const reportOverflow: ReportGalleryOverflow = overflow => { galleryOverflow.push(overflow); };
  function opened(state: ValidatedDocument, kind: ProjectFileKind, docIdEmbedded: boolean): Extract<ParsedProjectFile, OpenedProjectState> {
    return galleryOverflow.length ? { state, kind, docIdEmbedded, galleryOverflow } : { state, kind, docIdEmbedded };
  }

  if (kind === "html") return opened(services.migrateDocument(raw, { kind: "file" }, reportOverflow), kind, embedded);

  const tablePictures = contents?.table.flatMap(row => MD_IMAGE_PREFIX_RE.exec(row.visualText.trim())?.[1] ?? []) ?? [];
  const pictures = await prepareProjectPictures(raw, tablePictures, reading);
  try {
    if (!reading()) return null;
    if (!contents) return opened(services.migrateDocument(raw, { kind: "file" }, reportOverflow, url => pictures.get(url)), kind, embedded);
    let project: MarkdownProject;
    try { project = migrateMarkdownContents(contents, services, reportOverflow, url => pictures.get(url)); }
    catch { return null; }
    const rowsDiffer = project.table.length !== project.state.rows.length;
    if (rowsDiffer) {
      const tableUrls = new Set(tablePictures);
      for (const url of pictures.keys()) if (!tableUrls.has(url)) pictures.delete(url);
    }
    const reconciled = await applyMarkdownProject(project, opts, services, url => pictures.get(url), admission);
    if (!reconciled) return { error: "cancelled" };
    const parsed = opened(reconciled, "md", project.docIdEmbedded);
    return rowsDiffer ? { ...parsed, rowsDiffer: true } : parsed;
  } finally { pictures.clear(); }
}
