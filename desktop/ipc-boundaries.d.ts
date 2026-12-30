import type { DesktopMainTab, DesktopMainWindow, DesktopLookupMap } from "./main-types.d.ts";

import type { App, BrowserWindow, Dialog, IpcMainEvent, IpcMainInvokeEvent, Menu, NativeTheme, Shell, WebContents } from "electron";
import type { NativeReplicaReply } from "../shared/native-replica.d.ts";
import type { FileCopyProblem } from "../shared/shared-file-copy.d.ts";
import type {
  DesktopIpcArgs, DesktopIpcResult, DesktopWireBoot,
  DesktopWireHistoryMeta, DesktopWireLaunch, DesktopWirePathReveal,
  DesktopWireUpdateStatus
} from "../shared/desktop-contract.d.ts";
import type { createDraftStore } from "./drafts.ts";
import type { createHistoryStore } from "../shared/history-store.ts";
import type * as importHistoryPolicy from "../shared/history-policy.ts";
import type { sniffImageMime as importSniffImageMime } from "../shared/blob-policy.ts";
import type { openableVideoPath } from "../shared/video-embed.ts";
import type { createBundleJobs } from "./bundle-jobs.ts";
import type { BundleMoveGrant } from "./bundle-copy.ts";
import type { DesktopIpcWrappers } from "./ipc-setup.ts";
import type { createVoiceComposition } from "./voice-composition.ts";
import type { createPdfPrinter } from "./print-pdf.ts";
import type { createBlobStore } from "./blob-store.ts";
import type { FileKeys, RefusedLaunchFile, createFileRegistry, filesLanding } from "./file-service.ts";
import type { createSavePicks } from "./save-picks.ts";
import type { createRecents } from "./recents.ts";
import type { createDocClaims } from "./doc-claims.ts";
import type { createRestoreNotice } from "./restore-notice.ts";
import type { createThemeChoice } from "./window-appearance.ts";
import type { createCloseQuit } from "./close-quit.ts";
import type { createQuitFiles } from "./quit-files.ts";
import type { createContextMenus } from "./context-menus.ts";
import type { createUnreachableTabs } from "./unreachable-tabs.ts";
import type { createTabRegistry } from "./tab-registry.ts";
import type { SharedScriptIdentity } from "../shared/shared-script.ts";
import type { createDesktopStateStore } from "./desktop-state.ts";

export type DesktopIpcEvent = IpcMainEvent | IpcMainInvokeEvent;
export type DesktopQuitHandover = ReturnType<typeof createQuitFiles>["handover"];




export interface DesktopMainCommon {
  tabOf: (event: DesktopIpcEvent) => DesktopMainTab | null;
  tabs: DesktopLookupMap<string, DesktopMainTab>;
  windowsById: DesktopLookupMap<string, DesktopMainWindow>;
  fileIds: ReturnType<typeof createFileRegistry>;
  recents: ReturnType<typeof createRecents>;
  testMode: boolean;
  draftStore: () => ReturnType<typeof createDraftStore> | null;
  draftsPreviousSession: () => string;
  shellStateForWindow: (id: string) => DesktopIpcResult<"splitpage:tabstrip-get-state">;
  createTab: (windowId: string, options: {
    source: DesktopMainTab["source"]; launchIntent: DesktopWireLaunch;
    tabId?: string | undefined; pendingPayload?: DesktopMainTab["pendingPayload"]; index?: unknown; shared?: NonNullable<DesktopMainTab["shared"]>;
    title?: string; deferred?: boolean;
  }) => DesktopMainTab | null;
  activateTab: (id: string | undefined) => void;
  requestCloseTab: ReturnType<typeof createCloseQuit>["requestCloseTab"];
  reorderTab: (id: string | undefined, index: number | undefined) => boolean;
  moveTabToWindow: (tabId: string, windowId: string, index?: number) => boolean;
}

export interface DesktopFileIpcDependencies extends Pick<DesktopMainCommon, "tabOf" | "fileIds" | "recents" | "testMode">, Pick<ReturnType<typeof createTabRegistry>, "tabOnFile"> {
  fileKeys: Pick<FileKeys, "read" | "same">;
  reservedCopyPath?: (absPath: string) => boolean;
  mayBeCopyPath?: (absPath: string) => Promise<"kept" | "maybe" | null>;
  documentsPath: () => string;
  dialog: {
    showOpenDialog: (parent: BrowserWindow | undefined, options: Parameters<Dialog["showOpenDialog"]>[0]) => ReturnType<Dialog["showOpenDialog"]>;
    showMessageBoxSync: (parent: BrowserWindow | undefined, options: Parameters<Dialog["showMessageBoxSync"]>[0]) => ReturnType<Dialog["showMessageBoxSync"]>;
    showSaveDialog: (parent: BrowserWindow | undefined, options: {
      defaultPath: string | undefined; filters: { name: string; extensions: string[] }[] | undefined; properties?: "showOverwriteConfirmation"[];
    }) => ReturnType<Dialog["showSaveDialog"]>;
  };
  dialogParentFor: (event: DesktopIpcEvent) => BrowserWindow | undefined;
  consumeTestDialogAnswer: () => unknown;
  testDialogsSeen: () => number;
  bundleJobs: Pick<ReturnType<typeof createBundleJobs>, "noteSaveTarget" | "prepareWrite" | "planSave" | "chooseSave" | "exportPlanToken" | "noteExportTarget" | "planExport" | "startExport">;
  savePicks: Pick<ReturnType<typeof createSavePicks>, "ticket" | "claim" | "hold" | "whileWriting" | "release">;
}

export interface DesktopDocumentIpcDependencies extends Pick<DesktopMainCommon, "tabOf" | "tabs" | "fileIds" | "recents" | "windowsById" | "testMode" | "draftStore">, Pick<ReturnType<typeof createTabRegistry>, "tabOnFile"> {
  fileKeys: Pick<FileKeys, "reached">;
  pathToTabId: Map<string, string>;
  documentStateChanged?: (tab: DesktopMainTab) => void;
  contentShown?: (tab: DesktopMainTab) => void;
  canAttachFile?: (tab: DesktopMainTab, absPath: string) => boolean;
  detachSharedTab: (tab: DesktopMainTab) => Promise<boolean>;
  routeSharedRecent: (tab: DesktopMainTab, fileId: string) => { where: "other-tab" | "new-tab" } | null;
  nativeReplicaForDevice: (sender: WebContents, request: unknown) => Promise<NativeReplicaReply>;
  sharedMediaForDevice?: (event: IpcMainInvokeEvent, ...args: DesktopIpcArgs<"splitpage:shared-media">)
    => Promise<DesktopIpcResult<"splitpage:shared-media">>;
  unindexTabSource: (tab: DesktopMainTab) => void;
  indexTabSource: (tab: DesktopMainTab) => void;
  applyWindowTitle: (window: DesktopMainWindow) => void;
  pushShellState: (windowId: string) => void;
  persistShellState: () => void;
  docClaims: ReturnType<typeof createDocClaims>;
  flushPendingPayload: (tab: DesktopMainTab, options?: { force: boolean }) => void;
  deliverPendingJoin: (tab: DesktopMainTab) => void;
  deliverMenuCommand: (tab: DesktopMainTab) => void;
  restoreNotice: Pick<ReturnType<typeof createRestoreNotice>, "isFor" | "deliver">;
  routeOpenPath: (path: unknown, options: { fromWindowId: string; fromTabId: string }) => DesktopIpcResult<"splitpage:route-open"> | null | Promise<DesktopIpcResult<"splitpage:route-open"> | null>;
  isFileCopy: (absPath: string) => boolean;
  noticeRefusedFiles: (refused: RefusedLaunchFile[]) => void;
  draftFiniteNumber: (value: unknown) => number | null;
  draftBodyTooLarge: (text: string) => boolean;
  buildDraftHeader: (tab: DesktopMainTab, payload: Record<string, unknown>) => Parameters<ReturnType<typeof createDraftStore>["write"]>[1];
  pendingDraftFlushes: Map<number, (result: object) => void>;
}

export interface VideoFileGrant {
  readonly path: string;
  readonly sender: number;
  readonly move: BundleMoveGrant | null;
}

export interface DesktopShellIpcDependencies extends Pick<DesktopMainCommon, "tabOf" | "draftStore" | "testMode"> {
  launchIntentFor: (tab: DesktopMainTab) => DesktopWireBoot["launchIntent"];
  draftsIsHeld: (id: string) => boolean;
  hadPriorSession: () => boolean;
  shell: Pick<Shell, "openExternal" | "openPath" | "showItemInFolder">;
  pickLocalAsset: (event: DesktopIpcEvent) => Promise<string | null>;
  nativeTheme: Pick<NativeTheme, "themeSource">;
  themeChoice: Pick<ReturnType<typeof createThemeChoice>, "write">;
  videoFileGrants: Map<string, VideoFileGrant>;
  ATTACHABLE_FILE: RegExp;
  openableVideoPath: typeof openableVideoPath;
  bundleJobs: Pick<ReturnType<typeof createBundleJobs>, "copy" | "move" | "moveGrantOf" | "cancel" | "inspectPath" | "openBeside" | "openBundled">;
  testVideoOpens: string[];
  testPathReveals: DesktopWirePathReveal[];
  videoThumbnail: (...args: DesktopIpcArgs<"splitpage:video-thumbnail">) => Promise<DesktopIpcResult<"splitpage:video-thumbnail">>;
  updateStatus: () => DesktopWireUpdateStatus;
  skipUpdateCheck: boolean;
  setUpdateStatus: (patch: Partial<DesktopWireUpdateStatus>) => void;
  checkForUpdate: () => Promise<void>;
  downloadUpdate: () => Promise<DesktopIpcResult<"splitpage:update-download">>;
  runUpdateInstaller: () => Promise<DesktopIpcResult<"splitpage:update-install">>;
  openPrompterInBrowser: (tab: DesktopMainTab | null) =>Promise<DesktopIpcResult<"splitpage:prompter-open-in-browser">>;
  voiceHelperInstance: ReturnType<typeof createVoiceComposition>["voiceHelperInstance"];
}

export type DesktopHistoryStoreBoundary = ReturnType<typeof createHistoryStore>;

export interface DesktopHistoryBlobIpcDependencies {
  historyStore: () => DesktopHistoryStoreBoundary | null;
  historyHolds: Map<number, { docId: string; id: string }[]>;
  historyProtectList: (value: unknown) => { docId: string; id: string }[];
  historyWireMeta: <M extends DesktopWireHistoryMeta | null | undefined>(meta: M) => M extends DesktopWireHistoryMeta ? DesktopWireHistoryMeta : M;
  blobStore: () => ReturnType<typeof createBlobStore> | null;
  historyPolicy: Pick<typeof importHistoryPolicy, "HISTORY_OLDER_KEY" | "HISTORY_SNAP_ID_RE" | "historyUtf8Length" | "sanitizeHistoryMeta">;
  sniffImageMime: typeof importSniffImageMime;
  DOC_ID_RE: RegExp;
}

export interface DesktopTabStripIpcDependencies extends Pick<DesktopMainCommon, "tabs" | "shellStateForWindow" | "createTab" | "activateTab" | "requestCloseTab" | "reorderTab" | "moveTabToWindow" | "recents"> {
  focusShared: (identity: SharedScriptIdentity) => boolean;
  tabStripWindowOf: (event: DesktopIpcEvent) => DesktopMainWindow | null;
  tearOffToNewWindow: (tabId: string, x: number, y: number) => void;
  showTabMenu: (tabId: string) => void;
}

export interface DesktopTestModeIpcDependencies extends Pick<DesktopMainCommon, "testMode" | "tabOf" | "tabs" | "windowsById" | "requestCloseTab" | "draftStore" | "draftsPreviousSession" | "createTab" | "activateTab" | "moveTabToWindow">, Pick<DesktopShellIpcDependencies, "testPathReveals"> {
  app: Pick<App, "quit" | "getPath">;
  BrowserWindow: Pick<typeof BrowserWindow, "fromWebContents">;
  Menu: Pick<typeof Menu, "getApplicationMenu">;
  contextMenus: Pick<ReturnType<typeof createContextMenus>, "lastShown">;
  createTabWindow: (options: object) => DesktopMainWindow;
  liveWindows: () => DesktopMainWindow[];
  testExternalOpens: string[];
  testVideoOpens: string[];
  windowReveals: () => { window: number; reason: string }[];
  prompterShare: ReturnType<typeof createVoiceComposition>["prompterShare"];
  voiceHelperInstance: ReturnType<typeof createVoiceComposition>["voiceHelperInstance"];
}

export interface DesktopPrintIpcDependencies {
  pdfPrinter: ReturnType<typeof createPdfPrinter>;
}

export type DesktopRegisterIpcGroup = (wrappers: DesktopIpcWrappers) => void;

export interface DesktopCloseQuitDependencies extends Pick<DesktopMainCommon, "testMode" | "tabs" | "windowsById" | "draftStore" | "activateTab">, Pick<DesktopTestModeIpcDependencies, "liveWindows"> {
  app: Pick<App, "on" | "quit" | "relaunch" | "isPackaged">;
  dialog: Pick<DesktopFileIpcDependencies["dialog"], "showMessageBoxSync">;
  tabHasFile: (tab: DesktopMainTab | null | undefined) => boolean;
  tabIsUnsaved: (tab: DesktopMainTab | null | undefined) => boolean;
  draftsHasDraft: (id: string) => boolean;
  requestDraftFlush: (tab: DesktopMainTab | null | undefined, budgetMs: number, keep?: boolean, mode?: "check" | "new") => Promise<object>;
  hasSharedFileCopy?: (tab: DesktopMainTab) => boolean;
  chooseSharedFileCopy?: (tab: DesktopMainTab, problem: FileCopyProblem, verb: string) =>
    Promise<"retry" | "new" | "continue" | "cancel">;
  draftFlushBudgetMs: number;
  draftsList: ReturnType<typeof createDraftStore>["list"];
  draftsDiscardForUserDecision: (ids: (string | undefined)[], reason: string) => void;
  draftsDiscardClean: (id: string | undefined) => void;
  consumeTestDialogAnswer: () => unknown;
  focusWindow: (id: string) => void;
  destroyTabView: (id: string | undefined) => void;
  closeAsked?: (tabIds: readonly string[]) => void;
  closeCancelled?: (tabIds: readonly string[]) => void;
  startInstallerNow: (event: { preventDefault: () => void }, handover: DesktopQuitHandover) => DesktopIpcResult<"splitpage:update-install">;
  spawn: Parameters<typeof createQuitFiles>[2];
  prompterShare: DesktopTestModeIpcDependencies["prompterShare"];
  voiceHelper: () => Pick<ReturnType<DesktopTestModeIpcDependencies["voiceHelperInstance"]>, "stopAll"> | null;
  bundleCopies: () => Pick<ReturnType<typeof createBundleJobs>, "abortAll" | "busy" | "idle"> | null;
  filesLanding: typeof filesLanding;
}

export interface DesktopSessionRestoreDependencies extends Pick<DesktopMainCommon, "tabs" | "windowsById" | "draftStore" | "createTab" | "activateTab">, Pick<ReturnType<typeof createTabRegistry>, "pathToTabId" | "claimRoutingKey" | "firstWindowRecord"> {
  unreachableTabs: Pick<ReturnType<typeof createUnreachableTabs>, "hold" | "check" | "afterCheck">;
  reservedForCopy?: (absPath: string) => boolean;
  canRestoreShared?: (source: Extract<DesktopMainTab["source"], { kind: "shared" }>) => boolean;
  app: Pick<App, "on">;
  BrowserWindow: Pick<typeof BrowserWindow, "getAllWindows">;
  desktopState: Pick<ReturnType<typeof createDesktopStateStore>, "read">;
  draftsList: ReturnType<typeof createDraftStore>["list"];
  createTabWindow: (options: Partial<Pick<ReturnType<ReturnType<typeof createDesktopStateStore>["read"]>["windows"][number], "windowId" | "bounds" | "maximized">>) => DesktopMainWindow;
  liveWindows: DesktopTestModeIpcDependencies["liveWindows"];
  payloadForSource: (source: DesktopMainTab["source"]) => DesktopMainTab["pendingPayload"];
  routeLaunchFile: (file: string) => void;
  argvFilesToOpen: string[];
  persistShellState: DesktopDocumentIpcDependencies["persistShellState"];
  restoreShared: boolean;
}
