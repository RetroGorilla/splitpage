import type { LocalFilesOwnerPorts } from "../../../application/transitions/local-files-ports.ts";
import type { LocalFileMenuPorts, LocalFileMenuControls } from "../../../features/file-menu/local-files-ports.ts";
import type { ImportSavingPorts } from "../../../application/save/import-saving-ports.ts";
import type { LocalFileAccess, LocalFileReference } from "../../../application/files/local-file-access.ts";
import { localFileAccess } from "../../../adapters/files/local-files.ts";
import { sameFile } from "../../../adapters/files/file-target.ts";
import { forgetLastFileHandle, loadLastFileHandle, rememberLastFileHandle } from "../../../adapters/files/last-file.ts";
import { detectTwoColumnFormat, parseImportRows } from "../../../adapters/formats/import-text.ts";
import { docxToRows } from "../../../adapters/formats/docx.ts";
import { csvToRows } from "../../../adapters/formats/csv.ts";
import { normalizeImportedRows } from "../../../adapters/formats/import-rows.ts";
import { parseProjectFileState } from "../../../adapters/formats/project-file.ts";
import { exportAssetsRequest } from "../../../adapters/formats/export-assets.ts";
import { standaloneHtmlFor } from "../../../adapters/page/standalone-html.ts";
import { desktopPort } from "../../../adapters/desktop/desktop-port.ts";
import { presence } from "./desktop-presence.ts";
import { recents } from "./desktop.ts";
import { capabilities, entryCapabilities } from "./capabilities.ts";
import { noteAbsorbedDirty, noteReload, sharedSession } from "../session-owner.ts";
import { amendHome, fileHome, importHome, setHome } from "../location-owner.ts";
import { saveChanges, unsavedFor, requestSave } from "../save-owners.ts";
import { settleLiveInput } from "../transition-owners.ts";
import { sharedCommandRefusalNotice } from "./shared-command-notices.ts";
import { documentIdentity } from "./document-identity-controls.ts";
import { stampRow } from "../session-merge.ts";
import { captureExportDocument, loadExportAssets } from "../export-capture.ts";
import { offerFileMerge, resetMergeOffer } from "../merge-review.ts";
import { isExportAction, rememberExport } from "../file-menu-export-controls.ts";
import { documentLifetime, documentReader } from "./document.ts";
import { notices } from "./effects.ts";
import { exports as formats, fileDelivery } from "./files.ts";
import { place } from "./location.ts";
import { confirmation, saves, fileConflicts, fileWrites } from "./saving.ts";
import { transitions, history, openingActivity } from "./transitions.ts";
import { panelControl } from "./panels.ts";
import { brollView, preferenceValues } from "./preferences.ts";
import { resetProductionPanel } from "./production.ts";
import { text } from "./text.ts";
import { actions } from "./actions.ts";
import { pdfPrinter, printDialog } from "./printing.ts";
import { exportBrowserPdf } from "../../../features/file-menu/browser-pdf.ts";
import { exportDesktopPdf } from "../../../features/file-menu/desktop-pdf.ts";
import { exportScriptWithFiles } from "../gallery.ts";
import { documentEntry } from "./document-entry.ts";
import type { ExportDocument } from "../../../core/document/export-document.ts";
import type { ExportAssetRequest } from "../../../application/export/assets.ts";

function fileExportAssets(doc: ExportDocument): ExportAssetRequest {
  const request = exportAssetsRequest(doc);
  return sharedSession() ? Object.freeze({ ...request, shared: true }) : request;
}

// why: a replacement by the same id writes nothing to the file being left, but a copy never gets its last words
async function homeBeside(arriving: LocalFileReference, docId: string): Promise<unknown> {
  const home = fileHome(), open = home?.handle;
  return open && documentReader.current()?.docId === docId && !await sameFile(open, arriving) ? home : null;
}

async function isOpen(arriving: LocalFileReference | null | undefined, docId: string | null): Promise<boolean> {
  const home = fileHome();
  if (!home) return false;
  if (arriving && home.handle) return sameFile(home.handle, arriving);
  return docId !== null && documentReader.current()?.docId === docId;
}

export function localFilesOwnerPorts(menu: () => LocalFileMenuControls): LocalFilesOwnerPorts {
  const files: LocalFileAccess = localFileAccess(window);
  return {
    opening: openingActivity,
    entry: documentEntry,
    capability: entryCapabilities,
    document: documentReader,
    session: { ...documentLifetime, noteAbsorbedDirty, noteReload: (content, onGalleryOverflow) => { noteReload(content as Parameters<typeof noteReload>[0], onGalleryOverflow); } },
    transitions,
    history,
    saving: confirmation,
    saves: { unsaved: saves.unsaved, changes: saveChanges },
    writes: fileWrites,
    timers: { start: (run, ms) => setTimeout(run, ms), stop: (timer) => { clearTimeout(timer as ReturnType<typeof setTimeout>); } },
    settleInput: () => {
      const refusal = settleLiveInput();
      if (!refusal) return true;
      sharedCommandRefusalNotice(notices, () => false)(refusal === "writer-unsettled" ? "native-input-pending" : refusal);
      return false;
    },
    conflicts: fileConflicts,
    location: { amendHome, setHome, fileHome, importHome },
    isOpen,
    lastFile: { permitted: () => entryCapabilities.lastFileResume().allowed, load: loadLastFileHandle, remember: rememberLastFileHandle, forget: forgetLastFileHandle },
    syncIdentity: () => { documentIdentity.syncDocIdentity(); },
    stamps: { stampRow },
    notices,
    resetProductionPanel,
    panels: panelControl,
    imports: {
      parseProjectFileState: async (file, arriving, reading, afterRead) => {
        const parsed = await parseProjectFileState(file as Parameters<typeof parseProjectFileState>[0], { reading, afterRead });
        if (!arriving || !parsed || "error" in parsed) return parsed;
        return { ...parsed, copyBeside: await homeBeside(arriving, parsed.state.docId) };
      },
      detectTwoColumnFormat,
      parseImportRows,
      docxToRows: (file, afterRead, leftOut) => docxToRows(file as Parameters<typeof docxToRows>[0], afterRead, leftOut),
      csvToRows,
      normalizeImportedRows: (rows, sanitize) => normalizeImportedRows(rows as Parameters<typeof normalizeImportedRows>[0], sanitize)
    },
    text,
    preferences: preferenceValues,
    resumeNeeded: (handle) => { menu().showResumeBanner(handle); },
    desktop: {
      running: presence.running,
      openFileDialog: () => requireDesktop().openFileDialog(),
      openDroppedScript: (file) => requireDesktop().openDroppedScript(file),
      routeOpen: (request) => requireDesktop().routeOpen(request),
      openFailed: recents.openFailed
    },
    files,
    chooseFallback: () => { (document.getElementById("open-file-input") as HTMLInputElement).click(); }
  };
}

export function importSavingPorts(menu: () => LocalFileMenuControls): ImportSavingPorts {
  return {
    capability: capabilities,
    location: { importHome, amendHome },
    saving: { request: (request) => requestSave(request as Parameters<typeof requestSave>[0]), unsavedFor },
    buildFileData: (kind, base) => menu().buildFileData(kind, base),
    files: localFileAccess(window),
    delivery: fileDelivery,
    notices
  };
}

export function localFileMenuPorts(menu: () => LocalFileMenuControls): LocalFileMenuPorts {
  return {
    document: documentReader,
    preferences: preferenceValues,
    place,
    exports: { captureExportDocument, loadExportAssets },
    formats,
    assets: { request: fileExportAssets },
    standaloneHtml: standaloneHtmlFor,
    brollView,
    notices,
    delivery: fileDelivery,
    scriptFiles: { export: exportScriptWithFiles },
    merge: { offer: offerFileMerge, reset: resetMergeOffer },
    pdfPrint: { export: (kind, options, alive) => exportBrowserPdf({
      exports: { captureExportDocument, loadExportAssets }, formats, assets: { request: fileExportAssets },
      brollView, notices, desktop: presence.running, printDialog
    }, kind, options, alive) ?? exportDesktopPdf({
      exports: { captureExportDocument, loadExportAssets }, formats, assets: { request: fileExportAssets },
      brollView, notices, delivery: fileDelivery, desktop: presence.running, pdfPrinter,
      baseName: () => menu().exportBaseName()
    }, kind, options, alive) },
    exportControls: { isExportAction, rememberExport },
    actions
  };
}

function requireDesktop(): NonNullable<ReturnType<typeof desktopPort>> {
  const port = desktopPort();
  if (!port) throw new Error("The desktop is unavailable");
  return port;
}
