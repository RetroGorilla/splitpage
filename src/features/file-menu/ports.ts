import type { CollaborationReads } from "../../application/collaboration/state.ts";
import type { FileCopyReads } from "../../application/collaboration/file-copy.ts";
import type { OpenBoxes } from "../../application/editing/open-boxes.ts";
import type { MenuItemPort, NoticePort } from "../../application/effects/ports.ts";
import type { ExportCardDecl, ExportChoice, ExportRegistry, FileNameOptions } from "../../application/export/registry.ts";
import type { RecentFileData, RecentFiles } from "../../application/files/recent-files.ts";
import type { DocumentPlace } from "../../application/location/document-place.ts";
import type { Preferences } from "../../application/preferences/preferences.ts";
import type { SaveConfirmation, SaveState } from "../../application/save/save-state.ts";
import type { ScreenState } from "../../application/screen.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { CapabilityPort } from "../../application/session/ports.ts";
import type { SidePanels } from "../../application/side-panels.ts";
import type { TextServices } from "../../application/text/services.ts";
import type { DocumentDestination, DocumentEntryAdmission, DocumentOpeningActivity } from "../../application/transitions/ports.ts";
import type { DocumentOpening } from "../../application/transitions/sources.ts";
import type { Transitions } from "../../application/transitions/transitions.ts";
import type { IdSource } from "../../core/document/ports.ts";
import type { ExportCaptureOptions, ExportDocument } from "../../core/document/export-document.ts";
import type { ValidatedDocument } from "../../core/document/validated.ts";
import type { DocxRun } from "../../core/text/projections.ts";

interface ExportPreviewPort {
  readonly facts: (doc: ExportDocument) => {
    seconds: number; runtime: string; words: number; date: string;
    target: { seconds: number } | null;
    status: { todo: number; ready: number; shot: number };
  };
  readonly beats: (doc: ExportDocument) => {
    number: string; start: string; seconds: number; read: string; readSet: boolean;
    status: { id: string; label: string };
  }[];
  readonly breakdown: (doc: ExportDocument) => {
    catId: string; categoryLabel: string; name: string; status: string; statusLabel: string;
    owner: string; notes: string; inScript: string; beats: string[];
  }[];
  readonly shots: (doc: ExportDocument) => {
    beat: string; start: string;
    items: { shot: boolean; name: string; location: string; props: string[]; flagged: boolean }[];
  }[];
  readonly runs: (html: unknown, numbers: Readonly<Record<string, number>>) => (Omit<DocxRun, "tag"> & {
    tag?: { color?: string | null }; markers?: number[];
  })[];
  readonly narration: (doc: ExportDocument, options: { directions?: boolean }) => ExportDocument["beats"];
  readonly meta: (doc: ExportDocument) => string;
  readonly statusLine: (doc: ExportDocument) => string;
  readonly printedNoBeats: string;
  readonly scenes: (doc: ExportDocument) => { name: string; total: string; start: number }[];
  readonly shotSummary: (doc: ExportDocument) => string;
  readonly commentCount: (doc: ExportDocument) => number;
  readonly markdown: (doc: ExportDocument) => string;
  readonly markdownTable: (doc: ExportDocument) => string;
  readonly tagColor: (category: string) => string | null;
}

export interface FileMenuExportPorts {
  readonly document: Pick<DocumentReader, "current" | "onChange" | "onReplaced">;
  readonly text: Pick<TextServices, "cellOf">;
  readonly notices: Pick<NoticePort, "show">;
  readonly menuItems: MenuItemPort<Element>;
  readonly exports: Pick<ExportRegistry, "cards" | "card" | "byAction" | "isAction" | "exporters" | "onChange">;
  readonly capture: (options?: ExportCaptureOptions) => ExportDocument;
  readonly pictures: {
    readonly readable: (sha: string) => boolean;
    readonly load: (doc: ExportDocument) => Promise<unknown>;
  };
  readonly preview: ExportPreviewPort;
  readonly fileName: (format: string, options: FileNameOptions) => string;
  readonly printWorkflow: (action: string) => boolean;
  readonly exportAction: (action: string, leftOutSaid?: boolean) => boolean;
  readonly onMenuRefresh: (listener: () => void) => () => void;
}

export interface ExportAgainState {
  readonly hidden: boolean;
  readonly disabled: boolean;
  readonly reason: string;
  readonly label: string;
}

export interface FileMenuExportControls {
  readonly openExportDialog: (options?: { action?: string }) => boolean;
  readonly exportAgain: () => void;
  readonly exportAgainItemState: () => ExportAgainState;
}

interface ExportDialogFormat extends ExportCardDecl {
  readonly action?: string | undefined;
  readonly choices?: readonly (ExportChoice & { readonly action: string | undefined })[];
}

export interface FileMenuExportMount extends FileMenuExportControls {
  readonly captureExportDocument: (options?: ExportCaptureOptions) => ExportDocument;
  readonly exportFormatList: () => ExportDialogFormat[];
  readonly exportActionName: (action: string | null | undefined) => string | undefined;
  readonly isExportAction: (action: unknown) => boolean;
  readonly lastExportAction: () => string | null;
  readonly rememberExport: (action: string | null | undefined) => void;
  readonly exportActionReason: (action: string | null | undefined) => string;
  readonly exportSummary: (action: string) => string;
  readonly exportFileNameFor: (action: string) => string;
  readonly exportDialogOpen: () => boolean;
  readonly closeExportDialog: () => void;
  readonly dispose: () => void;
}

export interface FileMenuExportActionPorts {
  readonly screen: () => ScreenState;
  readonly closeMenu: () => void;
}

export interface FileMenuControls {
  readonly toggleFileMenu: (force?: boolean, options?: { focusFirst?: boolean; returnFocus?: boolean }) => void;
  readonly fileMenuOpen: () => boolean;
  readonly toggleSubmenu: (name: string | null, force?: boolean, focusFirst?: boolean) => void;
  readonly refreshFileMenu: () => void;
  readonly refreshOpenFileMenu: () => void;
  readonly onFileMenuRefresh: (listener: () => void) => () => void;
  readonly startNewScript: () => boolean;
  readonly openLongDemo: () => boolean;
}

export interface FileMenuDropdownMount extends FileMenuControls {
  readonly dispose: () => void;
}

export interface FileMenuDropdownPorts {
  readonly entry: DocumentEntryAdmission;
  readonly openingActivity: Pick<DocumentOpeningActivity, "track" | "protect">;
  readonly document: Pick<DocumentReader, "current">;
  readonly place: Pick<DocumentPlace, "home" | "writtenOut">;
  readonly desktop: () => boolean;
  readonly recents: Pick<RecentFiles, "available" | "list" | "routeOpen" | "read" | "openFailed">;
  readonly recentHandle: (entry: RecentFileData | undefined) => { readonly getFile: () => Promise<File> };
  readonly opening: DocumentOpening;
  readonly transitions: Pick<Transitions<DocumentDestination>, "startNew">;
  readonly notices: Pick<NoticePort, "show">;
  readonly saves: Pick<SaveState, "busyHere" | "unsaved">;
  readonly openBoxes: Pick<OpenBoxes, "open">;
  readonly saving: SaveConfirmation;
  readonly preferences: Pick<Preferences, "defaultWpm" | "clock">;
  readonly panels: Pick<SidePanels, "close">;
  readonly finishShotLine: () => void;
  readonly resetProductionPanel: () => void;
  readonly ids: Pick<IdSource, "id">;
  readonly prepareDocument: (raw: unknown) => ValidatedDocument;
  readonly syncIdentity: () => void;
  readonly longDemo: { readonly state: { readonly title: string; readonly rows: readonly unknown[] } };
  readonly collaboration: Pick<CollaborationReads, "snapshot">;
  readonly sharedFileCopy?: FileCopyReads;
  readonly collaborationItems?: readonly { readonly id: string; readonly label: string; readonly group: string; readonly available: () => boolean }[];
}

export interface FileMenuActionPorts {
  readonly capability: Pick<CapabilityPort, "saveDestinations">;
  readonly notices: Pick<NoticePort, "show">;
  readonly createBundle: () => Promise<void>;
  readonly canCreateBundle: () => boolean;
  readonly screen: () => ScreenState;
  readonly desktop: () => boolean;
  readonly saves: Pick<SaveState, "busy" | "busyHere">;
  readonly canQueueSave: () => boolean;
  readonly save: (options?: { saveAs?: boolean }) => Promise<void>;
  readonly openBoxes: Pick<OpenBoxes, "open" | "commit">;
  readonly sharedCopy?: (() => (() => Promise<void>) | undefined) | undefined;
  readonly openFile: () => Promise<unknown>;
  readonly openImport: () => void;
}

export interface AutosaveActionPorts {
  readonly capability: Pick<CapabilityPort, "autosave">;
  readonly notices: Pick<NoticePort, "show">;
  readonly screen: () => ScreenState;
  readonly autosave: { readonly on: () => boolean; readonly toggle: () => void };
}
