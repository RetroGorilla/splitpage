import type { BusyNotices, NoticePort } from "../effects/ports.ts";
import type { LocalFileAccess, LocalFileData, LocalFileReference } from "../files/local-file-access.ts";
import type { DocumentLocation } from "../location/document-location.ts";
import type { FileConflicts } from "../save/file-conflict.ts";
import type { FileWritesInFlight, SaveConfirmation, SaveState } from "../save/save-state.ts";
import type { DocumentReader } from "../session/document-reader.ts";
import type { CommonDocumentSession, StandaloneDocumentSession } from "../session/document-session.ts";
import type { CapabilityPort, TimerPort } from "../session/ports.ts";
import type { SessionMergeOwner } from "../session/session-merge-ports.ts";
import type { SidePanels } from "../side-panels.ts";
import type { TextServices } from "../text/services.ts";
import type { Preferences } from "../preferences/preferences.ts";
import type { DocumentDestination, DocumentEntryAdmission, DocumentOpeningActivity, HistoryPort, OpeningProtection } from "./ports.ts";
import type { DocumentSource } from "./sources.ts";
import type { Transitions } from "./transitions.ts";
import type { DraftParsedFile } from "../recovery/drafts-ports.ts";
import type { ImportFormats, ImportedRow, LeftOutColumns } from "../formats/import-formats.ts";
import type { AfterProjectRead, OpenedProjectState } from "../formats/project-file-services.ts";
import type { DesktopIpcArgs, DesktopIpcResult } from "../../../shared/desktop-contract.d.ts";

export interface LocalFileOpening {
  readonly kind: string;
  readonly file?: LocalFileData | null | undefined;
  readonly read?: () => Promise<LocalFileData | null>;
  readonly handle?: LocalFileReference | null;
  readonly parsed?: OpenedProjectState;
  readonly protection?: OpeningProtection;
  readonly options?: { readonly skipSnapshot?: boolean; readonly silent?: boolean; readonly resumed?: boolean; readonly reload?: boolean; readonly automatic?: boolean } | null;
}

export interface LocalFileImports {
  readonly parseProjectFileState: (file: unknown, arriving?: LocalFileReference | null, reading?: () => boolean, afterRead?: AfterProjectRead) => Promise<DraftParsedFile | null>;
  readonly docxToRows: (file: LocalFileData, afterRead: () => boolean, leftOut?: LeftOutColumns) => ReturnType<ImportFormats["docx"]>;
  readonly csvToRows: (text: string, leftOut?: LeftOutColumns) => ImportedRow[];
  readonly detectTwoColumnFormat: (text: string) => string | null;
  readonly parseImportRows: (text: string, mode: string, leftOut?: LeftOutColumns) => unknown;
  readonly normalizeImportedRows: (rows: unknown, sanitize: TextServices["sanitizeHtml"]) => ImportedRow[];
}

export interface LocalFilesOwnerPorts {
  readonly opening: Pick<DocumentOpeningActivity, "track" | "bytesRead" | "protect">;
  readonly entry: DocumentEntryAdmission;
  readonly capability: Pick<CapabilityPort, "reload">;
  readonly document: Pick<DocumentReader, "current">;
  readonly session: {
    readonly epoch: CommonDocumentSession["epoch"];
    readonly noteAbsorbedDirty: (kind: Extract<Parameters<StandaloneDocumentSession["settle"]>[0], "reload" | "adopt">) => void;
    readonly noteReload: (...args: Parameters<StandaloneDocumentSession["absorbReload"]>) => void;
  };
  readonly transitions: Pick<Transitions<DocumentDestination>, "open">;
  readonly history: HistoryPort;
  readonly saving: SaveConfirmation;
  readonly saves: Pick<SaveState, "unsaved"> & { readonly changes: () => number };
  readonly writes: FileWritesInFlight;
  readonly timers: Pick<TimerPort, "start" | "stop">;
  readonly settleInput: () => boolean;
  readonly conflicts: Pick<FileConflicts, "close" | "current">;
  readonly location: Pick<DocumentLocation, "amendHome" | "setHome" | "fileHome" | "importHome">;
  readonly isOpen: (arriving: LocalFileReference | null | undefined, docId: string | null) => Promise<boolean>;
  readonly lastFile: { readonly permitted: () => boolean; readonly load: () => Promise<LocalFileReference | null>; readonly remember: (handle: LocalFileReference | null | undefined) => Promise<void>; readonly forget: (handle: LocalFileReference) => Promise<void> };
  readonly syncIdentity: () => void;
  readonly stamps: Pick<SessionMergeOwner, "stampRow">;
  readonly notices: Pick<NoticePort, "show"> & { readonly busy: Pick<BusyNotices, "begin" | "end"> };
  readonly resetProductionPanel: () => void;
  readonly panels: Pick<SidePanels, "close">;
  readonly imports: LocalFileImports;
  readonly text: Pick<TextServices, "sanitizeHtml">;
  readonly preferences: Pick<Preferences, "defaultWpm">;
  readonly resumeNeeded: (handle: LocalFileReference) => void;
  readonly desktop: {
    readonly running: () => boolean;
    readonly openFileDialog: () => Promise<DesktopIpcResult<"splitpage:open-file-dialog">>;
    readonly openDroppedScript: (file: unknown) => Promise<DesktopIpcResult<"splitpage:dropped-script">>;
    readonly routeOpen: (...args: DesktopIpcArgs<"splitpage:route-open">) => Promise<DesktopIpcResult<"splitpage:route-open">>;
    readonly openFailed: () => void;
  };
  readonly files: LocalFileAccess;
  readonly chooseFallback: () => void;
}

export interface LocalFilesOwner {
  readonly startLocalFiles: (ports: LocalFilesOwnerPorts) => () => void;
  readonly projectFileSource: () => DocumentSource<LocalFileOpening>;
  readonly tryResumeLastProject: () => Promise<void>;
  readonly resumeFromHandle: (handle: LocalFileReference | null | undefined, permitted?: () => boolean) => Promise<boolean>;
  readonly openLocalFile: () => Promise<void>;
  readonly openDroppedFile: (file: LocalFileData) => Promise<boolean>;
  readonly reloadFileFromDisk: () => Promise<void>;
  readonly reloadProjectFromDisk: () => Promise<void>;
}
