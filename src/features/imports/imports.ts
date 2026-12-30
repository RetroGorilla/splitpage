import type { ImportIntoNewDocument } from "../../application/formats/import-formats.ts";
import type { LocalFileOpening } from "../../application/transitions/local-files-ports.ts";
import type { ImportDialogControls, ImportDialogOptions, ImportDialogPorts, ImportDialogSource } from "./ports.ts";
import type { DocumentRow, ValidatedDocument } from "../../core/document/validated.ts";
import { importRowsCommand } from "../../application/commands/import-rows.ts";
import { leftOutNotice } from "../../application/effects/left-out-columns.ts";
import { sameScript } from "../../application/session/operation.ts";
import { truncateForPreview } from "../../core/document/text-policy.ts";
import { fileKindFromName } from "../../../shared/file-names.ts";
import { holdFocus, returnHeldFocus } from "../common/held-focus.ts";
import type { HeldFocus } from "../common/held-focus.ts";

let ports: ImportDialogPorts | null = null;
let window: Window | null = null, document: Document | null = null;
function running() { return ports as ImportDialogPorts; }
function sanitizeHtml(html: string) { return running().text.sanitizeHtml(html); }

const IMPORT_SCAN_KEY = "splitpage-import-scans";

function brollScanEnabled() {
  let saved;
  try { saved = JSON.parse((window as Window).localStorage.getItem(IMPORT_SCAN_KEY) || "{}"); } catch (e) { saved = null; }
  return !saved || typeof saved !== "object" || (saved as Record<string, unknown>).broll !== false;
}

function brollScanBox() {
  return (document as Document).querySelector<HTMLInputElement>('[data-import-scan="broll"]');
}

function renderImportScanOption() {
  const host = (document as Document).getElementById("import-scan-options");
  if (!host) return;
  host.innerHTML = '<label class="import-scan-toggle">' +
    '<input type="checkbox" data-import-scan="broll"' + (brollScanEnabled() ? ' checked' : '') + '>' +
    '<span>Look for B-roll lines and track them</span>' +
    '<span class="import-scan-hint">A line starting “B-roll:” becomes a shot on the b-roll list, and keeps its status when the line is reworded.</span>' +
  '</label>';
}

function chosenImportScan() {
  const box = brollScanBox();
  const chosen = box ? box.checked : brollScanEnabled();
  try { (window as Window).localStorage.setItem(IMPORT_SCAN_KEY, JSON.stringify({ broll: chosen })); } catch (e) {}
  return function (doc: ValidatedDocument, rows: readonly DocumentRow[]) {
    if (!chosen) { (ports as ImportDialogPorts).formats.declineBroll(rows); return ""; }
    const n = (ports as ImportDialogPorts).formats.anchorBroll(doc, rows);
    return n ? n + " B-roll line" + (n === 1 ? "" : "s") + " found and tracked." : "";
  };
}

function getImportMode() {
  const checked = (document as Document).querySelector<HTMLInputElement>('input[name="import-split"]:checked');
  return checked ? checked.value : "paragraph";
}

function maybeAutoDetectTwoColumn(text: string) {
  if ((ports as ImportDialogPorts).mode.touched()) return;
  if (running().formats.detect(text)) {
    const radio = (document as Document).querySelector<HTMLInputElement>('input[name="import-split"][value="twocolumn"]');
    if (radio) radio.checked = true;
  }
}

function updateImportPreview() {
  const el0 = (document as Document).getElementById("import-preview");
  if (pendingFileRows) {
    const n0 = pendingFileRows.length;
    (el0 as HTMLElement).textContent = pendingFileName + " — this will create " + n0 + " beat"+ (n0 === 1 ? "" : "s") +
      ", columns and formatting kept. Type below to use pasted text instead.";
    return;
  }
  const text = ((document as Document).getElementById("import-textarea") as HTMLTextAreaElement).value;
  const mode = getImportMode();
  const rows = running().formats.parse(text, mode);
  const el = (document as Document).getElementById("import-preview");
  if (!(rows as NonNullable<typeof rows>).length) {
    (el as HTMLElement).textContent = "Paste some text to see a preview.";
    return;
  }
  const n = (rows as NonNullable<typeof rows>).length;
  const label = n + " beat" + (n === 1 ? "" : "s");
  if (mode === "twocolumn") {
    const v = truncateForPreview(((rows as NonNullable<typeof rows>)[0] as NonNullable<typeof rows>[number]).visualText, 34) || "(empty)";
    const a = truncateForPreview(((rows as NonNullable<typeof rows>)[0] as NonNullable<typeof rows>[number]).audioText, 34) || "(empty)";
    (el as HTMLElement).textContent = "This will create " + label + " — first beat: Visual “" + v + "” / Audio “" + a + "”";
  } else {
    (el as HTMLElement).textContent = "This will create " + label + " — first: “" + truncateForPreview(((rows as NonNullable<typeof rows>)[0] as NonNullable<typeof rows>[number]).audioText, 70) + "”";
  }
}

let pendingFileRows: DocumentRow[] | null = null;
let pendingFileName = "";
let pendingFileLeftOut: readonly string[] = [];
let importIntoNewDocument: ImportIntoNewDocument | null = null;
let importModalEpoch = 0;
let importDecodes = 0;

function clearPendingFileRows() {
  importDecodes++;
  if (!pendingFileRows) return;
  pendingFileRows = null;
  pendingFileName = "";
  updateImportPreview();
}

function captureImportPreview() {
  const epoch = importModalEpoch;
  const decode = importDecodes;
  return function () { return epoch === importModalEpoch && decode === importDecodes; };
}

let importOperation: ReturnType<ImportDialogPorts["ownership"]["capture"]> | null = null;
let importReturnFocus: HeldFocus | null = null;

function openImportModal(opts?: ImportDialogOptions) {
  if (((document as Document).getElementById("import-modal") as HTMLElement).hidden) importReturnFocus = holdFocus(document as Document, (ports as ImportDialogPorts).selection);
  importModalEpoch++;
  importIntoNewDocument = (opts && typeof opts.intoNewDocument === "function") ? opts.intoNewDocument : null;
  importOperation = importIntoNewDocument ? null : running().ownership.capture();
  ((document as Document).getElementById("import-modal") as HTMLElement).classList.toggle("is-new-document", !!importIntoNewDocument);
  ((document as Document).getElementById("import-textarea") as HTMLTextAreaElement).value = "";
  ((document as Document).getElementById("import-replace") as HTMLInputElement).checked = false;
  (ports as ImportDialogPorts).mode.reset();
  pendingFileRows = null;
  pendingFileName = "";
  const paragraphRadio = (document as Document).querySelector<HTMLInputElement>('input[name="import-split"][value="paragraph"]');
  if (paragraphRadio) paragraphRadio.checked = true;
  renderImportScanOption();
  updateImportPreview();
  ((document as Document).getElementById("import-modal") as HTMLElement).hidden = false;
  ((document as Document).getElementById("import-textarea") as HTMLTextAreaElement).focus();
}

function closeImportModal() {
  importModalEpoch++;
  const modal = (document as Document).getElementById("import-modal") as HTMLElement;
  const shown = !modal.hidden;
  modal.hidden = true;
  importIntoNewDocument = null;
  importOperation = null;
  const back = importReturnFocus;
  importReturnFocus = null;
  if (shown) returnHeldFocus(document as Document, (ports as ImportDialogPorts).selection, back);
}

function importAsked() {
  return { modal: importModalEpoch, decode: ++importDecodes, operation: importOperation };
}

function stillAsked(asked: ReturnType<typeof importAsked>) {
  return asked.modal === importModalEpoch && asked.decode === importDecodes &&
    (!asked.operation || sameScript(running().ownership, asked.operation));
}

function importDocumentSource(): ImportDialogSource {
  return {
    id: "import",
    takes: function (opening) { return opening.kind === "import"; },
    open: function (opening) { return handleImportFile(opening.file); }
  };
}

async function handleImportFile(file: LocalFileOpening["file"]) {
  if (!file) return;
  const asked = importAsked();
  const kind = fileKindFromName(file.name);
  if (kind === "splitpage" || kind === "html") {
    running().notices.show("That is a Splitpage project — open it with File ▸ Open…", "warn");
    return;
  }
  if (kind === "docx" || kind === "csv") {
    let rows;
    const leftOut: string[] = [];
    const noteLeftOut = (names: readonly string[]) => { leftOut.push(...names); };
    try {
      if (kind === "csv") {
        const text = await running().formats.text(file);
        if (!stillAsked(asked)) return;
        rows = running().formats.csv(text, noteLeftOut);
      } else {
        rows = (await running().formats.docx(file, undefined, noteLeftOut)).rows;
      }
    } catch (err) {
      if (stillAsked(asked)) running().notices.show(importFileErrorMessage(err), "error");
      return;
    }
    if (!stillAsked(asked)) return;
    if (!rows || !(rows as NonNullable<typeof rows>).length) { running().notices.show("No beats found in that file.", "warn"); return; }
    pendingFileRows = rows;
    pendingFileName = file.name;
    pendingFileLeftOut = leftOut;
    ((document as Document).getElementById("import-textarea") as HTMLTextAreaElement).value = "";
    updateImportPreview();
    return;
  }
  let text;
  try {
    text = await running().formats.text(file);
  } catch (err) {
    if (stillAsked(asked)) running().notices.show("Could not read that file.", "error");
    return;
  }
  if (!stillAsked(asked)) return;
  pendingFileRows = null;
  pendingFileName = "";
  ((document as Document).getElementById("import-textarea") as HTMLTextAreaElement).value = text;
  maybeAutoDetectTwoColumn(text);
  updateImportPreview();
}

function importFileErrorMessage(err: unknown) {
  if (err && (err as Error).message === "no-decompression-stream") return "This browser can't unzip .docx files — try Chrome or Edge.";
  if (err && (err as Error).message === "damaged-zip-entry") return "This Word file appears damaged. Try another copy.";
  if (err && ((err as Error).message === "not-a-zip" || (err as Error).message === "no-document-xml")) return "That doesn't look like a Word document.";
  return "Could not read that file.";
}

function confirmImport() {
  let newRows;
  const leftOut: string[] = [];
  if (pendingFileRows) {
    newRows = pendingFileRows;
    leftOut.push(...pendingFileLeftOut);
  } else {
    const text = ((document as Document).getElementById("import-textarea") as HTMLTextAreaElement).value;
    const rows = running().formats.parse(text, getImportMode(), names => { leftOut.push(...names); });
    if (!(rows as NonNullable<typeof rows>).length) {
      running().notices.show("Paste or choose some text first.", "warn");
      return;
    }
    newRows = running().formats.normalize(rows, sanitizeHtml);
  }
  const scan = chosenImportScan();
  if (importIntoNewDocument) {
    let found = "";
    newRows.forEach(function (row) { running().stampRow(row); });
    // why: a refused replacement has its own notice, and closing the dialog would lose the pasted text
    if (importIntoNewDocument(newRows, function (doc) { found = scan(doc, doc.rows); }) === false) return;
    running().noteEdit();
    finishImport(newRows.length, found, leftOut);
    return;
  }
  if (!importOperation || !sameScript(running().ownership, importOperation)) {
    closeImportModal();
    running().notices.show(IMPORT_MOVED, "warn");
    return;
  }
  const replace = ((document as Document).getElementById("import-replace") as HTMLInputElement).checked;
  if (replace && running().edits.allowed() && running().document.read(hasRows)) running().history.keep("Before replacing beats on import");
  const imported = importRowsCommand({ rows: newRows, replace: replace, scan: scan }, (ports as ImportDialogPorts).edits.stamps);
  const outcome = running().edits.run(imported.command);
  if (outcome.kind === "failed") throw outcome.error;
  if (outcome.kind !== "applied" && outcome.kind !== "committed") {
    closeImportModal();
    return;
  }
  const report = imported.report();
  finishImport(report.count, report.found, leftOut);
}

const IMPORT_MOVED = "The script changed while the import was open, so nothing was imported. Open the import again to bring the text in.";

function hasRows(doc: Parameters<Parameters<ImportDialogPorts["document"]["read"]>[0]>[0]) {
  return !!doc && doc.rows.length > 0;
}

function finishImport(count: number, found: string, leftOut: readonly string[]) {
  closeImportModal();
  const more = [found, leftOutNotice(leftOut)].filter(Boolean).join(" ");
  running().notices.show("Imported " + count + " beat" + (count === 1 ? "" : "s") + "." +
    (more ? " " + more : ""), "ok");
}

function extractGoogleDocId(input: string) {
  const s = (input || "").trim();
  const m = /\/document\/d\/([a-zA-Z0-9_-]+)/.exec(s);
  if (m) return m[1] as string;
  if (/^[a-zA-Z0-9_-]{15,}$/.test(s)) return s;
  return null;
}

let gdocReturnFocus: HeldFocus | null = null;

function openGdocModal() {
  if (((document as Document).getElementById("gdoc-modal") as HTMLElement).hidden) gdocReturnFocus = holdFocus(document as Document, (ports as ImportDialogPorts).selection);
  ((document as Document).getElementById("gdoc-url-input") as HTMLInputElement).value = "";
  ((document as Document).getElementById("gdoc-modal") as HTMLElement).hidden = false;
  ((document as Document).getElementById("gdoc-url-input") as HTMLInputElement).focus();
}

function closeGdocModal() {
  const modal = (document as Document).getElementById("gdoc-modal") as HTMLElement;
  const shown = !modal.hidden;
  modal.hidden = true;
  const back = gdocReturnFocus;
  gdocReturnFocus = null;
  if (shown) returnHeldFocus(document as Document, (ports as ImportDialogPorts).selection, back);
}

function confirmGdocImport() {
  const id = extractGoogleDocId(((document as Document).getElementById("gdoc-url-input") as HTMLInputElement).value);
  if (!id) { running().notices.show("That doesn't look like a Google Doc link.", "warn"); return; }
  const url = "https://docs.google.com/document/d/" + id + "/export?format=docx";
  if (running().desktop.running()) {
    running().desktop.openExternal(url);
    closeGdocModal();
    running().notices.show("Opening the Doc as a .docx download in your browser — once it's in your Downloads " +
      "folder, use File ▸ Open… to bring it in.", "ok", true);
    return;
  }
  const win = (window as Window).open(url, "_blank");
  if (!win) { running().notices.show("Your browser blocked the download — allow popups for this page and try again.", "warn"); return; }
  win.opener = null;
  closeGdocModal();
  running().notices.show("Downloading the Doc as .docx in a new tab — once it's in your Downloads folder, use File ▸ Open… to bring it in.", "ok", true);
}


export function mountImportDialog(next: ImportDialogPorts, realm = globalThis.window): ImportDialogControls {
  ports = next;
  window = realm;
  document = realm.document;
  return {
    maybeAutoDetectTwoColumn,
    updateImportPreview,
    clearPendingFileRows,
    captureImportPreview,
    openImportModal,
    closeImportModal,
    importDocumentSource,
    confirmImport,
    openGdocModal,
    closeGdocModal,
    confirmGdocImport,
    dispose: function () {
      if (ports !== next) return;
      importModalEpoch++;
      importDecodes++;
      importIntoNewDocument = null;
      importOperation = null;
      importReturnFocus = null;
      gdocReturnFocus = null;
      pendingFileRows = null;
      pendingFileName = "";
      ports = null;
    }
  };
}
