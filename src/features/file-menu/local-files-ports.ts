import type { ResumeHandle } from "./mount.ts";
import type { ActionRegistry } from "../../application/actions.ts";
import type { BusyNotices, NoticePort } from "../../application/effects/ports.ts";
import type { ExportAssetRequest } from "../../application/export/assets.ts";
import type { ExportRegistry, FileNameOptions } from "../../application/export/registry.ts";
import type { FileDelivery } from "../../application/files/file-delivery.ts";
import type { DocumentPlace } from "../../application/location/document-place.ts";
import type { BrollView } from "../../application/preferences/broll-view.ts";
import type { Preferences } from "../../application/preferences/preferences.ts";
import type { FileConflict } from "../../application/save/file-conflict.ts";
import type { BuiltLocalFile } from "../../application/save/import-saving-ports.ts";
import type { ExportKit } from "../../application/save/export-kit.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { SessionChange } from "../../application/session/change-set.ts";
import type { ExportDocument } from "../../core/document/export-document.ts";
import type { FileMenuExportMount } from "./ports.ts";
import type { PrintDialogPort } from "../../application/export/print-dialog.ts";
import type { PdfPrinter } from "../../application/export/pdf-printer.ts";

export interface BrowserPdfExportPorts extends Pick<LocalFileMenuPorts, "exports" | "formats" | "assets" | "brollView" | "notices"> {
  readonly desktop: () => boolean;
  readonly printDialog: PrintDialogPort;
}

export interface DesktopPdfExportPorts extends Pick<LocalFileMenuPorts, "exports" | "formats" | "assets" | "brollView" | "notices" | "delivery"> {
  readonly desktop: () => boolean;
  readonly pdfPrinter: PdfPrinter;
  readonly baseName: () => string;
}

export interface LocalFileMenuPorts {
  readonly document: Pick<DocumentReader, "current">;
  readonly preferences: Pick<Preferences, "clock">;
  readonly place: Pick<DocumentPlace, "importHome" | "fileHome">;
  readonly exports: Pick<ExportKit, "captureExportDocument" | "loadExportAssets">;
  readonly formats: Pick<ExportRegistry, "byId" | "byAction" | "isAction" | "card">;
  readonly assets: { readonly request: (doc: ExportDocument) => ExportAssetRequest };
  readonly standaloneHtml: (doc: ExportDocument) => unknown;
  readonly brollView: Pick<BrollView, "printView">;
  readonly notices: Pick<NoticePort, "show"> & { readonly busy: Pick<BusyNotices, "withBar"> };
  readonly delivery: FileDelivery;
  readonly scriptFiles: { readonly export: (zipName: string, scriptName: string, body: string, script: unknown) => Promise<boolean> };
  readonly pdfPrint: { readonly export: (kind: string, options: Readonly<Record<string, unknown>> | undefined, alive: () => boolean) => Promise<void> | null };
  readonly merge: { readonly offer: (file: FileConflict["current"], home: ReturnType<DocumentPlace["fileHome"]> | undefined) => Promise<void>; readonly reset: () => void };
  readonly exportControls: Pick<FileMenuExportMount, "isExportAction" | "rememberExport">;
  readonly actions: Pick<ActionRegistry, "invoke" | "has">;
}

interface LocalFileChipListeners {
  readonly session: (change: SessionChange) => void;
  readonly location: (change: string) => void;
  readonly save: (change: string) => void;
}

export interface LocalFileMenuControls {
  readonly updateFileChip: () => void;
  readonly fileChipListeners: (refresh: () => void) => LocalFileChipListeners;
  readonly exportFileName: (kind: string, baseName: string, options?: FileNameOptions) => string;
  readonly exportBaseName: () => string;
  readonly exportRequest: (kind: string, options?: Readonly<Record<string, unknown>>) => unknown;
  readonly buildFileData: (kind: string, baseName: string, options?: Readonly<Record<string, unknown>>) => Promise<BuiltLocalFile>;
  readonly showResumeBanner: (handle: ResumeHandle) => void;
  readonly hideResumeBanner: () => void;
  readonly pendingHandle: () => ResumeHandle | null;
  readonly showFileConflictView: (conflict: FileConflict | null) => void;
  readonly exportAs: (kind: string, more?: Readonly<Record<string, unknown>>) => Promise<void>;
  readonly runExport: (action: string | null, leftOutSaid?: boolean, choices?: Readonly<Record<string, unknown>>) => Promise<boolean>;
  readonly onFileMenuChoice: (listener: (action: string | null) => void) => () => void;
  readonly noteFileMenuChoice: (action: string | null) => void;
  readonly runExportAction: (action: string | null, leftOutSaid?: boolean) => boolean;
  readonly handleFileMenuAction: (action: string | null, source?: Parameters<ActionRegistry["invoke"]>[1]) => void;
  readonly dispose: () => void;
}
