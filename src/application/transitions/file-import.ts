import { SCHEMA_VERSION } from "../../core/document/fields.ts";
import type { GalleryOverflow } from "../../core/document/gallery.ts";
import { fileKindFromName } from "../../../shared/file-names.ts";
import { exportedTitle } from "../../core/text/markdown-name.ts";
import { galleryOverflowNotice } from "../effects/gallery-overflow.ts";
import { leftOutNotice } from "../effects/left-out-columns.ts";
import { plural } from "../../../shared/text.ts";
import type { createProjectRead } from "./opening-waits.ts";
import { NO_DESTINATION } from "./ports.ts";
import type { LocalFileOpening, LocalFilesOwnerPorts } from "./local-files-ports.ts";
import type { LocalFileData, LocalFileHandle, LocalFileReference } from "../files/local-file-access.ts";
import type { ImportedRow } from "../formats/import-formats.ts";

export interface ImportRead extends Pick<ReturnType<typeof createProjectRead>, "current" | "admit"> {
  readonly permitted: () => boolean;
}

type FileOptions = NonNullable<LocalFileOpening["options"]>;

export interface FileImportLifetime {
  readonly active: () => boolean;
  readonly reading: (label: string) => () => void;
}

export function createFileImport(ports: LocalFilesOwnerPorts, lifetime: FileImportLifetime) {
  const { active, reading } = lifetime;
  const currentDocument = ports.document.current;
  const { noteAbsorbedDirty, noteReload } = ports.session;
  const { setHome, fileHome, importHome } = ports.location;
  const stampRow = ports.stamps.stampRow;
  const showToast = ports.notices.show;
  const { detectTwoColumnFormat, parseImportRows, docxToRows, csvToRows, normalizeImportedRows } = ports.imports;
  const sanitizeHtml = ports.text.sanitizeHtml;
async function loadFileIntoEditor(file: LocalFileData | null | undefined, handle: LocalFileReference | null | undefined, opts: FileOptions | undefined, { current, admit, permitted }: ImportRead, reloadingProject = false): Promise<boolean> {
  if (!active()) return false;
  opts = opts || {};
  let kind = fileKindFromName((file as LocalFileData).name);
  if (kind === "splitpage" || kind === "html") kind = null;
  if (!kind) { showToast("That file type isn't supported — try .docx, .md, .txt or .csv.", "warn"); return false; }

  let newRows: ImportedRow[] | undefined, newTitle: string | null = null;
  const finishRead = reading("Reading " + (file as LocalFileData).name + "…");
  let release = finishRead, refused = false;
  const leftOut: string[] = [];
  const noteLeftOut = (names: readonly string[]) => { leftOut.push(...names); };
  function takeTurn(): boolean {
    const admitted = admit(permitted, finishRead);
    if (admitted) release = admitted.release;
    refused = !admitted;
    return !refused;
  }
  try {
    if (kind === "docx") {
      const parsed = await docxToRows(file as LocalFileData, takeTurn, noteLeftOut);
      if (refused || !current()) return false;
      newTitle = parsed.title;
      newRows = parsed.rows;
    } else if (kind === "csv") {
      const csvText = await ports.files.text(file as LocalFileData);
      if (!active()) return false;
      newRows = csvToRows(csvText, noteLeftOut);
    } else {
      const text = await ports.files.text(file as LocalFileData);
      if (!active()) return false;
      const mode = detectTwoColumnFormat(text) ? "twocolumn" : "paragraph";
      newRows = normalizeImportedRows(parseImportRows(text, mode, noteLeftOut), sanitizeHtml);
      const firstHeading = /^#\s+(.+)$/m.exec(text);
      // why: an anchor or a line break in someone else's Markdown heading is markup, not part of the title.
      if (firstHeading) newTitle = exportedTitle(text, firstHeading[1] as string) ?? (firstHeading[1] as string).replace(/<\/?(?:a|b|br|code|em|i|img|kbd|s|span|strong|sub|sup|u)(?:\s[^>]*)?\/?>/gi, "").trim();
    }
  } catch (err) {
    if (!current()) return false;
    let msg = "Could not read that file.";
    if (err && (err as Error).message === "no-decompression-stream") msg = "This browser can't unzip .docx files — try Chrome or Edge.";
    else if (err && (err as Error).message === "damaged-zip-entry") msg = "This Word file appears damaged. Try another copy.";
    else if (err && ((err as Error).message === "not-a-zip" || (err as Error).message === "no-document-xml")) msg = "That doesn't look like a Word document.";
    showToast(msg, "error");
    return false;
  } finally {
    release();
  }

  if (!current()) return false;
  if (!permitted()) return false;
  if (ports.entry.before((file as LocalFileData).name)) return false;
  if (!newRows || !newRows.length) { showToast("No beats found in that file.", "warn"); return false; }
  if (!admit(permitted, finishRead)) return false;
  if (ports.entry.replacing((file as LocalFileData).name)) return false;

  if ((opts.reload || opts.resumed || reloadingProject) && ports.settleInput() === false) return false;
  newRows.forEach(stampRow);
  const openedTitle = newTitle || (file as LocalFileData).name.replace(/\.[^.]+$/, "");
  const galleryOverflow: GalleryOverflow[] = [];
  const reportOverflow = (overflow: GalleryOverflow) => { galleryOverflow.push(overflow); };
  if (opts.reload) {
    ports.history.keep("Before reloading " + (file as LocalFileData).name + " from disk");
    noteReload({ title: openedTitle, rows: newRows }, reportOverflow);
  }
  const importFields = {
    name: (file as LocalFileData).name,
    handle: handle || null,
    format: kind,
    inPlace: !!(handle && (handle as LocalFileHandle).createWritable),
    dirty: false,
    lastModified: (file as LocalFileData).lastModified || null,
    size: (file as LocalFileData).size || null
  };
  if (opts.reload) {
    setHome("import", importFields);
  } else {
    ports.resetProductionPanel();
    // why: a file's title is plain text. Without an origin, loading cuts words in angle brackets out of it.
    const origin = /<[^>]*>/.test(openedTitle) ? { titleOrigin: "user" } : {};
    ports.transitions.open({
      from: { raw: { schema: SCHEMA_VERSION, title: openedTitle, ...origin, rows: newRows, wordsPerMinute: ports.preferences.defaultWpm() } },
      ...(reloadingProject && handle && fileHome()?.handle === handle ? { replacedFile: true } : {}),
      reason: "loadFileIntoEditor: the imported document as it was just read",
      keep: "Before opening " + (file as LocalFileData).name,
      destination: NO_DESTINATION,
      writtenOut: false,
      onGalleryOverflow: reportOverflow
    });
  }
  if (!active()) return true;
  const imported = importHome();

  noteAbsorbedDirty(opts.reload ? "reload" : "adopt");
  if (!active()) return true;
  if (imported) ports.location.amendHome(imported, { dirty: false });
  ports.panels.close("newtab-page");
  if (typeof ports.syncIdentity === "function") ports.syncIdentity();
  const overflow = galleryOverflowNotice(currentDocument(), galleryOverflow);
  const columns = leftOutNotice(leftOut);
  const opened = (opts.reload ? "Reloaded " : "Opened ") + (file as LocalFileData).name + " — " +
    plural(newRows.length, "beat", "beats") + (opts.reload ? "" : " — as a new document");
  if (overflow) showToast(columns ? overflow + " " + columns : overflow, "warn");
  else showToast(columns ? opened + ". " + columns : opened, "ok");
  return true;
}
  return loadFileIntoEditor;
}
