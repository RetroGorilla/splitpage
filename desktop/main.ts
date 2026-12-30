"use strict";

import type { DesktopNativePath, DesktopNativeFsPromises, DesktopNativeFs } from "./native-inputs.d.ts";

import type { DesktopMainTab, DesktopMainWindow } from "./main-types.d.ts";
import type { DesktopIpcEvent, DesktopFileIpcDependencies, DesktopShellIpcDependencies, DesktopHistoryBlobIpcDependencies, DesktopQuitHandover, VideoFileGrant } from "./ipc-boundaries.d.ts";

import type { DesktopWireHistoryMeta, DesktopWireUpdateStatus, DesktopIpcArgs, DesktopIpcReceiveArgs, DesktopIpcResult } from "../shared/desktop-contract.d.ts";

import type * as Electron from "electron";
import type * as NodeCrypto from "node:crypto";
import type * as NodeChildProcess from "node:child_process";
import type * as Drafts from "./drafts.ts";
import type * as FileService from "./file-service.ts";
import type { createSharedFileCopies as CreateSharedFileCopies } from "./shared-file-copy.ts";
import type { FileCopyProblem, SharedFileRecord, SharedFileResult } from "../shared/shared-file-copy.d.ts";
import type { NativeReplicaReply } from "../shared/native-replica.d.ts";
import type * as DocClaims from "./doc-claims.ts";
import type * as Recents from "./recents.ts";
import type * as SharedScripts from "../shared/shared-script.ts";
import type { SharedBeatTarget, SharedScriptIdentity } from "../shared/shared-script.ts";
import type * as WindowAppearance from "./window-appearance.ts";
import type * as TabRegistry from "./tab-registry.ts";
import type * as TabSuspension from "./tab-suspension.ts";
import type * as RestoreNotice from "./restore-notice.ts";
import type * as CloseQuit from "./close-quit.ts";
import type * as SessionRestore from "./session-restore.ts";
import type * as UnreachableTabs from "./unreachable-tabs.ts";
import type * as CrashedTabs from "./crashed-tabs.ts";
import type * as PageFullScreen from "./page-full-screen.ts";
import type * as WindowReveal from "./window-reveal.ts";
import type * as RefusedFiles from "./refused-files.ts";
import type * as MenuCommands from "./menu-commands.ts";
import type * as ViewMenu from "./view-menu.ts";
import type * as ContextMenus from "./context-menus.ts";
import type * as TabCommands from "./tab-commands.ts";
import type * as VoiceComposition from "./voice-composition.ts";
import type * as PrompterBrowser from "./prompter-browser.ts";
import type * as BlobStore from "./blob-store.ts";
import type * as HistoryFsBackend from "./history-fs-backend.ts";
import type * as DesktopState from "./desktop-state.ts";
import type * as UpdateRelease from "./update-release.ts";
import type * as IpcSetup from "./ipc-setup.ts";
import type { DesktopChannelModule } from "./ipc-channels.ts";
import type { createRelayOwner as CreateRelayOwner, createShareCreations as CreateShareCreations } from "./relay-owner.ts";
import type { createDesktopRelayAccount as CreateDesktopRelayAccount } from "./relay-account-store.ts";
import type * as RelayAccount from "../shared/relay-account.ts";
import type { createNativeReplicaFiles as CreateNativeReplicaFiles } from "./native-replica-files.ts";
import type { createRelaySetupWindow as CreateRelaySetupWindow } from "./relay-setup-window.ts";
import type * as IpcFiles from "./ipc-files.ts";
import type * as SavePicks from "./save-picks.ts";
import type * as IpcShell from "./ipc-shell.ts";
import type * as IpcDocument from "./ipc-document.ts";
import type * as IpcHistoryBlob from "./ipc-history-blob.ts";
import type * as IpcTabstrip from "./ipc-tabstrip.ts";
import type * as IpcTestMode from "./ipc-test-mode.ts";
import type * as IpcPrint from "./ipc-print.ts";
import type { readNativeMembership as ReadNativeMembership } from "../shared/native-membership.ts";
import type * as LinkPassword from "../shared/link-password.ts";
import type * as Transfer from "../shared/collaboration-transfer.ts";
import type { createNativeReplicaIpc as CreateNativeReplicaIpc } from "./native-replica-ipc.ts";
import type { createSharedMedia as CreateSharedMedia } from "./shared-media.ts";
import type { SharedMediaResult } from "../shared/shared-media.d.ts";
import type * as VideoPaths from "../shared/video-path.ts";
import type * as PrintPdf from "./print-pdf.ts";
import type * as HistoryPolicy from "../shared/history-policy.ts";
import type * as HistoryStore from "../shared/history-store.ts";
import type * as DocIdPolicy from "../shared/doc-id-policy.ts";
import type * as VideoEmbed from "../shared/video-embed.ts";
import type * as BundleCopy from "./bundle-copy.ts";
import type * as BundleJobs from "./bundle-jobs.ts";
import type * as BundleExport from "./bundle-export.ts";
import type * as HandoffRegistration from "./handoff-registration.ts";

type NativeMainOptions<T> = { [K in keyof T]: T[K] | undefined };
type NativeMainDialog = Omit<Electron.Dialog, keyof DesktopFileIpcDependencies["dialog"] | "showSaveDialogSync">
  & DesktopFileIpcDependencies["dialog"] & {
    showSaveDialogSync: (...args: Parameters<Electron.Dialog["showSaveDialogSync"]>) => ReturnType<Electron.Dialog["showSaveDialogSync"]> | undefined;
  };
type NativeMainMenu = Omit<typeof Electron.Menu, "buildFromTemplate"> & {
  buildFromTemplate: (...args: Parameters<typeof Electron.Menu.buildFromTemplate>) => Omit<Electron.Menu, "popup"> & {
    popup: (options?: NativeMainOptions<Electron.PopupOptions>) => ReturnType<Electron.Menu["popup"]>;
  };
};
type NativeMainElectron = Omit<typeof Electron, "dialog" | "BrowserWindow" | "Menu" | "shell" | "net"> & {
  dialog: NativeMainDialog;
  shell: Omit<Electron.Shell, "openPath"> & { openPath: (path: string | null) => ReturnType<Electron.Shell["openPath"]> };
  net: Omit<Electron.Net, "fetch"> & { fetch: (input: unknown, options?: Parameters<Electron.Net["fetch"]>[1]) => ReturnType<Electron.Net["fetch"]> };
  BrowserWindow: Omit<typeof Electron.BrowserWindow, never> & (new (options?: NativeMainOptions<Electron.BrowserWindowConstructorOptions>) => Electron.BrowserWindow);
  Menu: NativeMainMenu;
};

const {
  app, BrowserWindow, WebContentsView, Menu, protocol, net, ipcMain, dialog, shell,
  session, nativeTheme, screen, safeStorage
}: NativeMainElectron = require("electron");
const path: DesktopNativePath = require("node:path");
const fs: DesktopNativeFs = require("node:fs");
const fsp: DesktopNativeFsPromises = require("node:fs/promises");
const crypto: typeof NodeCrypto = require("node:crypto");
const { spawn }: { spawn: (command: string | null, args: readonly string[], options: NodeChildProcess.SpawnOptions) => NodeChildProcess.ChildProcess } = require("node:child_process");
const { execFile }: Pick<typeof NodeChildProcess, "execFile"> = require("node:child_process");
const { registerHandoffScheme, writeHandoffEntry }: {
  registerHandoffScheme: typeof HandoffRegistration.registerHandoffScheme; writeHandoffEntry: typeof HandoffRegistration.writeHandoffEntry
} = require("./handoff-registration.ts");
const { createDraftStore, MAX_BODY_BYTES }: { createDraftStore: typeof Drafts.createDraftStore; MAX_BODY_BYTES: typeof Drafts.MAX_BODY_BYTES } = require("./drafts.ts");
const {
  filesToOpenFrom, pathKey, createFileKeys, createFileRegistry, readFileEntry, filesLanding
}: { filesToOpenFrom: typeof FileService.filesToOpenFrom; pathKey: typeof FileService.pathKey; createFileKeys: typeof FileService.createFileKeys; createFileRegistry: typeof FileService.createFileRegistry; readFileEntry: typeof FileService.readFileEntry; filesLanding: typeof FileService.filesLanding } = require("./file-service.ts");
const { createDocClaims }: { createDocClaims: typeof DocClaims.createDocClaims } = require("./doc-claims.ts");
const { createRecents }: { createRecents: typeof Recents.createRecents } = require("./recents.ts");
const { createThemeChoice, backgroundColorFor, titleBarOverlayFor, reachableBounds, boundsToSave, tabArea, tornOffBounds }: { tornOffBounds: typeof WindowAppearance.tornOffBounds; createThemeChoice: typeof WindowAppearance.createThemeChoice; backgroundColorFor: typeof WindowAppearance.backgroundColorFor; titleBarOverlayFor: typeof WindowAppearance.titleBarOverlayFor; reachableBounds: typeof WindowAppearance.reachableBounds; boundsToSave: typeof WindowAppearance.boundsToSave; tabArea: typeof WindowAppearance.tabArea } = require("./window-appearance.ts");
const { createTabRegistry }: { createTabRegistry: typeof TabRegistry.createTabRegistry } = require("./tab-registry.ts");
const { createTabSuspension }: { createTabSuspension: typeof TabSuspension.createTabSuspension } = require("./tab-suspension.ts");
const { createRestoreNotice }: { createRestoreNotice: typeof RestoreNotice.createRestoreNotice } = require("./restore-notice.ts");
const { createCloseQuit }: { createCloseQuit: typeof CloseQuit.createCloseQuit } = require("./close-quit.ts");
const { createUnreachableTabs, lookInTime }: {
  createUnreachableTabs: typeof UnreachableTabs.createUnreachableTabs; lookInTime: typeof UnreachableTabs.lookInTime;
} = require("./unreachable-tabs.ts");
const { createCrashedTabs }: { createCrashedTabs: typeof CrashedTabs.createCrashedTabs } = require("./crashed-tabs.ts");
const { createPageFullScreen }: { createPageFullScreen: typeof PageFullScreen.createPageFullScreen } = require("./page-full-screen.ts");
const { createWindowReveal }: { createWindowReveal: typeof WindowReveal.createWindowReveal } = require("./window-reveal.ts");
const { createRefusedFilesNotice }: { createRefusedFilesNotice: typeof RefusedFiles.createRefusedFilesNotice } = require("./refused-files.ts");
const { createMenuCommands }: { createMenuCommands: typeof MenuCommands.createMenuCommands } = require("./menu-commands.ts");
const { viewMenuTemplate }: { viewMenuTemplate: typeof ViewMenu.viewMenuTemplate } = require("./view-menu.ts");
const { createContextMenus, pageMenuTemplate }: {
  createContextMenus: typeof ContextMenus.createContextMenus; pageMenuTemplate: typeof ContextMenus.pageMenuTemplate;
} = require("./context-menus.ts");
const { createTabCommands }: { createTabCommands: typeof TabCommands.createTabCommands } = require("./tab-commands.ts");
const { createSessionRestore }: { createSessionRestore: typeof SessionRestore.createSessionRestore } = require("./session-restore.ts");
const { createVoiceComposition }: { createVoiceComposition: typeof VoiceComposition.createVoiceComposition } = require("./voice-composition.ts");
const { createPrompterBrowser }: { createPrompterBrowser: typeof PrompterBrowser.createPrompterBrowser } = require("./prompter-browser.ts");
const { createBlobStore }: { createBlobStore: typeof BlobStore.createBlobStore } = require("./blob-store.ts");
const { createHistoryFsBackend, MAX_BODY_BYTES: HISTORY_MAX_BODY_BYTES }: { createHistoryFsBackend: typeof HistoryFsBackend.createHistoryFsBackend; MAX_BODY_BYTES: typeof HistoryFsBackend.MAX_BODY_BYTES } = require("./history-fs-backend.ts");
const {
  DESKTOP_STATE_VERSION,
  normalizeBounds, normalizeTabSource, normalizeSharedReference, createDesktopStateStore
}: { DESKTOP_STATE_VERSION: typeof DesktopState.DESKTOP_STATE_VERSION; normalizeBounds: typeof DesktopState.normalizeBounds; normalizeTabSource: typeof DesktopState.normalizeTabSource; normalizeSharedReference: typeof DesktopState.normalizeSharedReference; createDesktopStateStore: typeof DesktopState.createDesktopStateStore } = require("./desktop-state.ts");
const {
  DEFAULT_UPDATE_API, hasReleaseAssets, compareVersions, isAllowedDownloadHost, isAllowedDownloadHop, isAllowedReleaseUrl, pickUpdateAsset, findChecksumsAsset, checksumFor, installWhileQuitting, runningAppImage, prepareUpdateTarget
}: { DEFAULT_UPDATE_API: typeof UpdateRelease.DEFAULT_UPDATE_API; hasReleaseAssets: typeof UpdateRelease.hasReleaseAssets; compareVersions: typeof UpdateRelease.compareVersions; isAllowedDownloadHost: typeof UpdateRelease.isAllowedDownloadHost; isAllowedDownloadHop: typeof UpdateRelease.isAllowedDownloadHop; isAllowedReleaseUrl: typeof UpdateRelease.isAllowedReleaseUrl; pickUpdateAsset: typeof UpdateRelease.pickUpdateAsset; findChecksumsAsset: typeof UpdateRelease.findChecksumsAsset; checksumFor: typeof UpdateRelease.checksumFor; installWhileQuitting: typeof UpdateRelease.installWhileQuitting; runningAppImage: typeof UpdateRelease.runningAppImage; prepareUpdateTarget: typeof UpdateRelease.prepareUpdateTarget } = require("./update-release.ts");
const { createIpcSetup }: { createIpcSetup: typeof IpcSetup.createIpcSetup } = require("./ipc-setup.ts");
const { createFileIpc }: { createFileIpc: typeof IpcFiles.createFileIpc } = require("./ipc-files.ts");
const { createSavePicks }: { createSavePicks: typeof SavePicks.createSavePicks } = require("./save-picks.ts");
const { createShellIpc }: { createShellIpc: typeof IpcShell.createShellIpc } = require("./ipc-shell.ts");
const { createDocumentIpc }: { createDocumentIpc: typeof IpcDocument.createDocumentIpc } = require("./ipc-document.ts");
const { createHistoryBlobIpc }: { createHistoryBlobIpc: typeof IpcHistoryBlob.createHistoryBlobIpc } = require("./ipc-history-blob.ts");
const { createTabStripIpc }: { createTabStripIpc: typeof IpcTabstrip.createTabStripIpc } = require("./ipc-tabstrip.ts");
const { createTestModeIpc }: { createTestModeIpc: typeof IpcTestMode.createTestModeIpc } = require("./ipc-test-mode.ts");
const { createPrintIpc }: { createPrintIpc: typeof IpcPrint.createPrintIpc } = require("./ipc-print.ts");
const { createPdfPrinter }: { createPdfPrinter: typeof PrintPdf.createPdfPrinter } = require("./print-pdf.ts");
const { createBundleCopier }: { createBundleCopier: typeof BundleCopy.createBundleCopier } = require("./bundle-copy.ts");
const { createBundleJobs }: { createBundleJobs: typeof BundleJobs.createBundleJobs } = require("./bundle-jobs.ts");
const { createBundleExporter }: { createBundleExporter: typeof BundleExport.createBundleExporter } = require("./bundle-export.ts");

protocol.registerSchemesAsPrivileged([
  {
    scheme: "splitpage",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      codeCache: true
    }
  }
]);

if (process.env.SPLITPAGE_USER_DATA) {
  app.setPath("userData", process.env.SPLITPAGE_USER_DATA);
}

const TEST_MODE = process.env.SPLITPAGE_TEST === "1";
const TAB_SUSPENSION_DELAY_MS = 120_000;
const suspension = createTabSuspension(TEST_MODE ? Number(process.env.SPLITPAGE_TEST_TAB_SUSPEND_MS) || 0 : TAB_SUSPENSION_DELAY_MS);
const tabInvokes = new WeakMap<Electron.WebContents, number>();
// why: a reply from any other operation can leave work queued in the editor after main's invoke has finished
const settlingTabInvokes = new Set([
  "splitpage:blob-get", "splitpage:blob-missing", "splitpage:history-list", "splitpage:history-list-docs",
  "splitpage:history-get", "splitpage:history-touch", "splitpage:get-session-info", "splitpage:recents-list",
  "splitpage:update-status", "splitpage:voice-status",
  "splitpage:relay-owner-status", "splitpage:read-file", "splitpage:stat-file", "splitpage:same-file",
  "splitpage:bundle-create-plan", "splitpage:test-shell"
]);
const TEST_STARTUP_GATE = TEST_MODE ? process.env.SPLITPAGE_TEST_STARTUP_GATE : undefined;

let testDialogAnswers: unknown = null;
let testDialogCursor = 0;
let testDialogsSeen = 0;
const TEST_DIALOGS_FILE = TEST_MODE ? process.env.SPLITPAGE_TEST_DIALOGS || "" : "";
if (TEST_DIALOGS_FILE) {
  try {
    testDialogAnswers = JSON.parse(fs.readFileSync(TEST_DIALOGS_FILE, "utf8"));
    if (!Array.isArray(testDialogAnswers)) testDialogAnswers = null;
  } catch {
    testDialogAnswers = null;
  }
}
function consumeTestDialogAnswer() {
  testDialogsSeen++;
  if (!testDialogAnswers || testDialogCursor >= (testDialogAnswers as unknown[]).length) return undefined;
  return (testDialogAnswers as unknown[])[testDialogCursor++];
}

const SKIP_UPDATE_CHECK = process.env.SPLITPAGE_NO_UPDATE_CHECK === "1";

const testExternalOpens: string[] = [];
const testVideoOpens: string[] = [];
const testPathReveals: DesktopShellIpcDependencies["testPathReveals"] = [];
const videoFileGrants = new Map<string, VideoFileGrant>();
if (TEST_MODE) {

  const cancelIndex = (opts: Electron.MessageBoxSyncOptions | Electron.MessageBoxOptions | undefined) => (opts && typeof opts.cancelId === "number")
    ? opts.cancelId
    : Math.max(0, ((opts && opts.buttons) || ["OK"]).length - 1);
  const optsOf = <T>(args: [T] | [Electron.BaseWindow | undefined, T]) => args[args.length - 1] as T;
  dialog.showMessageBoxSync = (...args: [Electron.MessageBoxSyncOptions] | [Electron.BaseWindow | undefined, Electron.MessageBoxSyncOptions]) => cancelIndex(optsOf(args));
  dialog.showMessageBox = async (...args: [Electron.MessageBoxOptions] | [Electron.BaseWindow | undefined, Electron.MessageBoxOptions]) => ({ response: cancelIndex(optsOf(args)), checkboxChecked: false });
  dialog.showOpenDialogSync = () => undefined;
  dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
  dialog.showSaveDialogSync = () => undefined;
  dialog.showSaveDialog = async () => ({ canceled: true, filePath: "" });
  dialog.showErrorBox = (title, content) => console.error("[splitpage-test] error box: " + title + " — " + content);

  shell.openExternal = async (url) => { testExternalOpens.push(String(url)); };
}

const windowReveal = createWindowReveal({
  focused: () => BrowserWindow.getFocusedWindow(),
  hidden: TEST_MODE,
  throttle: !TEST_MODE || Number(process.env.SPLITPAGE_TEST_TAB_SUSPEND_MS) > 0
});

// why: a question asked over a window nobody can see yet would have nothing behind it
function revealBeforeAsking<Args extends unknown[], Result>(ask: (...args: Args) => Result): (...args: Args) => Result {
  return (...args) => {
    windowReveal.all("dialog");
    return ask(...args);
  };
}
dialog.showMessageBoxSync = revealBeforeAsking(dialog.showMessageBoxSync) as typeof dialog.showMessageBoxSync;
dialog.showMessageBox = revealBeforeAsking(dialog.showMessageBox) as typeof dialog.showMessageBox;
dialog.showOpenDialog = revealBeforeAsking(dialog.showOpenDialog) as typeof dialog.showOpenDialog;
dialog.showSaveDialog = revealBeforeAsking(dialog.showSaveDialog) as typeof dialog.showSaveDialog;

const APP_ROOT = app.isPackaged
  ? path.join(process.resourcesPath, "splitpage")
  : path.resolve(__dirname, "..");

const DESKTOP_BUILD = app.isPackaged ? path.join(APP_ROOT, "desktop-build") : path.join(__dirname, ".build");
const COLLABORATION_SETTING = (() => {
  try {
    const settingPath = path.join(app.isPackaged ? __dirname : DESKTOP_BUILD, "collaboration.json");
    return JSON.parse(fs.readFileSync(settingPath, "utf8")) as { collabUi?: unknown; testRelay?: unknown } | null;
  } catch {
    return null;
  }
})();
const COLLAB_UI = COLLABORATION_SETTING?.collabUi === true;
const TEST_RELAY = COLLAB_UI && COLLABORATION_SETTING?.testRelay === true;
const SHARED_ROOT = path.join(APP_ROOT, "shared");
const {
  readSharedScriptCatalogueEntry, readSharedScriptIdentity, sharedScriptKey,
  desktopHandoffScheme, isDesktopHandoffArgument, readDesktopHandoff
}: typeof SharedScripts =
  require(path.join(SHARED_ROOT, "shared-script.ts"));
const { readNativeMembership }: { readNativeMembership: typeof ReadNativeMembership } = require(path.join(SHARED_ROOT, "native-membership.ts"));
const historyPolicy: typeof HistoryPolicy = require(path.join(SHARED_ROOT, "history-policy.ts"));
const { HISTORY_OLDER_KEY, HISTORY_SNAP_ID_RE } = historyPolicy;
const { createHistoryStore, projectHistoryBucket }: typeof HistoryStore = require(path.join(SHARED_ROOT, "history-store.ts"));
const { sniffImageMime }: Pick<DesktopHistoryBlobIpcDependencies, "sniffImageMime"> = require(path.join(SHARED_ROOT, "blob-policy.ts"));
const {
  DOC_ID_RE, chooseDuplicateLoser, docIdFromSha256Hex, duplicateReplacementInput
}: typeof DocIdPolicy = require(path.join(SHARED_ROOT, "doc-id-policy.ts"));

const STATIC_ALLOWLIST: NonNullable<Parameters<typeof createVoiceComposition>[0]["staticAllowlist"]> = {
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "/manifest.webmanifest": { file: "manifest.webmanifest", type: "application/manifest+json; charset=utf-8" },
  "/icon.svg": { file: "icon.svg", type: "image/svg+xml" },
  "/icon-maskable.svg": { file: "icon-maskable.svg", type: "image/svg+xml" },
  "/sw.js": { file: "sw.js", type: "text/javascript; charset=utf-8" },
  "/help.md": { file: "help.md", type: "text/markdown; charset=utf-8" },
  "/VERSION": { file: "VERSION", type: "text/plain; charset=utf-8" }
};

const rawArgv = app.isPackaged ? process.argv.slice(1) : process.argv.slice(2);

const handoffScheme = desktopHandoffScheme(app.isPackaged, app.getName());
const { files: argvFilesToOpen, refused: queuedRefusedFiles } = launchFilesFrom(rawArgv, process.cwd());

function launchFilesFrom(argv: string[], cwd: string) {
  return filesToOpenFrom(argv.filter(arg => !isDesktopHandoffArgument(arg)), cwd);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {

const queuedHandoffs: (SharedScriptIdentity | SharedBeatTarget)[] = [];
const startupHandoff = COLLAB_UI && readDesktopHandoff(rawArgv, handoffScheme);
if (startupHandoff) queuedHandoffs.push(startupHandoff);
let launchRestored = false;
const queuedOpenPaths: string[] = [];
const pendingJoins = new WeakMap<DesktopMainTab, SharedScriptIdentity>();
const pendingBeats = new WeakMap<DesktopMainTab, SharedBeatTarget>();

if (TEST_MODE) {
  process.on("uncaughtException", (err) => {
    console.error("[splitpage-test] uncaught main-process error: " + ((err && (err as Error).stack) || err));
    app.exit(70);
  });
  process.on("unhandledRejection", (err) => {
    console.error("[splitpage-test] unhandled rejection: " + ((err && (err as Error).stack) || err));
  });
}

const fileIds = createFileRegistry();
let nextOpenRequestId = 0;

const TITLEBAR_H = 36;

const MIN_WINDOW_W = 480;
const MIN_WINDOW_H = 400;

const TABSTRIP_ROOT = app.isPackaged
  ? path.join(APP_ROOT, "tabstrip")
  : path.join(__dirname, "tabstrip");

const TABSTRIP_ALLOWLIST: typeof STATIC_ALLOWLIST = {
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "/tabstrip.js": { file: "tabstrip.js", type: "text/javascript; charset=utf-8" },
  "/tabstrip.css": { file: "tabstrip.css", type: "text/css; charset=utf-8" },
  "/chivo-latin.woff2": { file: "chivo-latin.woff2", type: "font/woff2" },
  "/chivo-latin-ext.woff2": { file: "chivo-latin-ext.woff2", type: "font/woff2" }
};

const fileKeys = createFileKeys();
const {
  tabs, windowsById, webContentsIdToTabId, pathToTabId, sharedTab,
  mintUniqueTabId, mintUniqueWindowId, firstWindowRecord, claimRoutingKey, tabOnFile, indexTabSource, unindexTabSource, leaveShared, departureStored
} = createTabRegistry({
  pathKey, fileKeys, sharedScriptKey,
  sourceChanged: (tab) => bundleJobs.noteScript(tab.id, tab.source.kind === "file" && typeof tab.source.absPath === "string" ? tab.source.absPath : null)
});

let lastFocusedWindowId: string | null = null;
let firstTabCreated = false;
let draftFlushReqId = 0;
const pendingDraftFlushes: Map<number, (result: object) => void> = new Map();
const testDraftFlushBudgetMs = TEST_MODE ? Number(process.env.SPLITPAGE_TEST_DRAFT_FLUSH_BUDGET_MS) : 0;
const DRAFT_FLUSH_BUDGET_MS = Number.isFinite(testDraftFlushBudgetMs) && testDraftFlushBudgetMs > 0
  ? testDraftFlushBudgetMs : 1500;
const restoreNotice = createRestoreNotice({
  tabs,
  liveWindows,
  send: (wc, payload) => wc.send("splitpage:restore-notice", payload)
});

const voice = createVoiceComposition({
  isPackaged: app.isPackaged, appRoot: APP_ROOT, testMode: TEST_MODE, tabs,
  staticAllowlist: STATIC_ALLOWLIST, cspHeader: readAppCsp
});
const openPrompterInBrowser = createPrompterBrowser({ tabs, voice, shell, testMode: TEST_MODE });

const closeConfirmedTabViews = new WeakSet<Electron.WebContentsView>();
const pageFullScreen = createPageFullScreen({ windowsById });

const {
  isQuitConfirmed, isClosing, isSessionEnding, sessionWritesAreFrozen, closeConfirmedWindows,
  attachWindowClose, requestCloseTab, requestCloseOtherTabs, quitToInstall, registerQuitHandlers, callOffQuit, onSecondInstance
} = createCloseQuit({
  app, dialog, testMode: TEST_MODE, tabs, windowsById, liveWindows, tabHasFile, tabIsUnsaved, draftsHasDraft,
  requestDraftFlush, draftFlushBudgetMs: DRAFT_FLUSH_BUDGET_MS, draftStore: () => draftStore, draftsList,
  draftsDiscardForUserDecision, draftsDiscardClean, consumeTestDialogAnswer, activateTab, focusWindow,
  destroyTabView, startInstallerNow, spawn, prompterShare: voice.prompterShare, voiceHelper: voice.voiceHelper,
  bundleCopies: () => bundleJobs, filesLanding,
  hasSharedFileCopy: tab => !!fileCopies && tab.source.kind === "shared" && !!fileCopies.lookup(sharedScriptKey(tab.source)),
  chooseSharedFileCopy: (tab, problem, verb) => askFileCopyChoice(tab, problem, verb.toLowerCase()),
  closeAsked: tabIds => tabCommands.closeAsked(tabIds), closeCancelled: tabIds => tabCommands.closeCancelled(tabIds)
});

const contextMenus = createContextMenus({ Menu, testMode: TEST_MODE });
const tabCommands = createTabCommands({
  windowsById, tabs, focusedWindow: () => focusedWindowRecord(), createTabWindow: () => createTabWindow({}), activateTab,
  focusWindow, requestCloseTab, requestCloseOtherTabs, cycleTab, tabOnFile, popup: contextMenus.popup,
  openFile: (absPath, windowId) => routeOpenPath(absPath, { fromWindowId: windowId }),
  sharedKept: identity => !!retainedSharedScript(identity), openShared: identity => routeDesktopHandoff(identity),
  noticeRefusedFiles: refused => noticeRefusedFiles(refused), hasDraft: draftsHasDraft, openDraft: reopenWithDraft
});

function reopenWithDraft(tabId: string, source: DesktopMainTab["source"], from: string) {
  const windowId = windowForOpening(from)?.id ?? from;
  createTab(windowId, { tabId, source, launchIntent: { type: "restore-draft" }, pendingPayload: payloadForSource(source) });
  try { draftStore?.hold(tabId); } catch { }
  focusWindow(windowId);
}

function homeKeyForClaim(tab: DesktopMainTab) {
  const absPath = tab.fileId ? fileIds.pathOf(tab.fileId) : null;
  if (absPath) return "file:" + pathKey(absPath);
  return null;
}

function tabWebContentsForClaim(webContentsId: number) {
  const tabId = webContentsIdToTabId.get(webContentsId);
  const view = tabId ? tabs.get(tabId)?.view : null;
  if (!view || view.webContents.isDestroyed()) return null;
  return view.webContents;
}

const docClaims = createDocClaims({
  policy: { DOC_ID_RE, chooseDuplicateLoser, docIdFromSha256Hex, duplicateReplacementInput },
  homeKeyOf: homeKeyForClaim,
  contentsFor: tabWebContentsForClaim,
  askToReassign: (wc, payload) => {
    void suspension.exclude(wc);
    wc.send("splitpage:reassign-doc-id", payload);
  }
});

let draftStore: ReturnType<typeof createDraftStore> | null = null;
let draftsPreviousSession = "none";
function draftsHasDraft(tabId: string) {
  try { return !!(draftStore && draftStore.hasDraft(tabId)); } catch { return false; }
}
function draftsIsHeld(tabId: string) {
  try { return !!(draftStore && draftStore.isHeld(tabId)); } catch { return false; }
}
function draftsList() {
  try { return draftStore ? draftStore.list() : []; } catch { return []; }
}
function draftsDiscardForUserDecision(tabIds: (string | undefined)[], reason: string) {
  if (!draftStore || !tabIds.length) return;
  try { draftStore.discardForUserDecision(tabIds, reason); }
  catch (err) {
    if (TEST_MODE) process.stderr.write(`[splitpage] draft discard failed: ${err && (err as Error).stack || err}\n`);
  }
}
function draftsDiscardClean(tabId: string | undefined) {
  if (!draftStore) return;
  try { Promise.resolve(draftStore.discardClean(tabId, Infinity)).catch(() => {}); } catch { }
}

function draftTestHooksFromEnv() {
  if (!TEST_MODE) return null;
  const hooks: NonNullable<NonNullable<Parameters<typeof createDraftStore>[0]>["testHooks"]> = {
    onKill() {
      process.kill(process.pid, "SIGKILL");
    }
  };
  const fail = process.env.SPLITPAGE_TEST_DRAFT_FAIL;
  if (typeof fail === "string" && fail) {
    const [code, count] = fail.split(":");
    if (code) hooks.failNext = { code, count: Number.isInteger(Number(count)) && Number(count) > 0 ? Number(count) : 1 };
  }
  const killAt = Number(process.env.SPLITPAGE_TEST_DRAFT_KILL_BEFORE_RENAME);
  if (Number.isInteger(killAt) && killAt > 0) hooks.killBeforeRenameAt = killAt;
  const delayMs = Number(process.env.SPLITPAGE_TEST_DRAFT_WRITE_DELAY_MS);
  if (Number.isFinite(delayMs) && delayMs > 0) hooks.writeDelayMs = delayMs;
  return hooks;
}

function initDraftStore() {
  try {
    draftStore = createDraftStore({
      dir: path.join(app.getPath("userData"), "drafts"),
      fs, fsp, path, crypto,
      appVersion: app.getVersion(),
      testHooks: draftTestHooksFromEnv()
    });
    const result = draftStore.init();
    draftsPreviousSession = (result && result.previousSession) || "none";
    return result;
  } catch (err) {
    draftStore = null;
    if (TEST_MODE) process.stderr.write(`[splitpage] draft store unavailable: ${err && (err as Error).stack || err}\n`);
    return { previousSession: "none", drafts: [] };
  }
}

function tabIsUnsaved(tab: DesktopMainTab | null | undefined): boolean {
  return !!(tab && !tab.crashedNotReloaded && (tab.dirty || (tab.source.kind !== "shared" && draftsIsHeld(tab.id))));
}

function tabHasFile(tab: DesktopMainTab | null | undefined): boolean {
  // why: a deferred tab never read its file, so closing it has no loaded copy to ask about or keep
  if (!tab || !tab.view || tab.crashedNotReloaded || !tab.source || tab.source.kind !== "file") return false;
  const absPath = tab.source.absPath;
  return typeof absPath === "string" && !!absPath;
}

const DRAFT_ORIGIN_KINDS = new Set<unknown>(["untitled", "file", "import"]);
const DRAFT_FILE_KINDS = new Set<unknown>(["md", "html", "splitpage"]);
const DRAFT_NAME_MAX = 300;

function draftScalarString(v: unknown, max: number) {
  if (typeof v !== "string" || !v) return null;
  /* eslint-disable-next-line no-control-regex -- stripping control characters
     is the function's job; the class is written out above. */
  const clean = v.replace(/[\x00-\x1f\x7f]/g, "").slice(0, max);
  return clean || null;
}

function draftFiniteNumber(v: unknown) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function buildDraftHeader(tab: DesktopMainTab, p: Record<string, unknown>) {
  const fileId = typeof p.fileId === "string" ? p.fileId : null;
  const filePath = fileId ? fileIds.pathOf(fileId) || null : null;
  const w = windowsById.get(tab.windowId);
  const index = w ? w.tabIds.indexOf(tab.id) : -1;
  return {
    title: draftScalarString(p.title, DRAFT_NAME_MAX) || "",
    docId: typeof p.docId === "string" && DOC_ID_RE.test(p.docId) ? p.docId : null,
    docIdWrittenOut: p.docIdWrittenOut === true,
    schema: draftFiniteNumber(p.schema),
    editSeq: draftFiniteNumber(p.editSeq),
    origin: {
      kind: DRAFT_ORIGIN_KINDS.has(p.originKind) ? p.originKind as string : "untitled",
      filePath,
      fileName: filePath ? path.basename(filePath) : null,
      fileKind: DRAFT_FILE_KINDS.has(p.fileKind) ? p.fileKind as string : null,
      importName: draftScalarString(p.importName, DRAFT_NAME_MAX),
      baseLastModified: draftFiniteNumber(p.baseLastModified)
    },
    placement: { windowKey: tab.windowId, index: index >= 0 ? index : 0, active: !!(w && w.activeTabId === tab.id) }
  };
}

function draftBodyTooLarge(str: string) {
  if (str.length > MAX_BODY_BYTES) return true;
  return Buffer.byteLength(str, "utf8") > MAX_BODY_BYTES;
}

function requestDraftFlush(tab: DesktopMainTab | null | undefined, budgetMs: number, keep?: boolean,
  fileCopyMode?: "check" | "new"): Promise<object> {
  return new Promise((resolve) => {
    if (!tab || !tab.view || tab.view.webContents.isDestroyed()) { resolve({ ok: false, code: "NO_TAB" }); return; }
    const contents = tab.view.webContents;
    const reqId = ++draftFlushReqId;
    const timer = setTimeout(() => {
      if (pendingDraftFlushes.delete(reqId)) resolve({ ok: false, code: "NO_ANSWER" });
    }, budgetMs);
    pendingDraftFlushes.set(reqId, (result) => {
      clearTimeout(timer);
      resolve(result);
    });
    function send() {
      if (!pendingDraftFlushes.has(reqId)) return;
      try {
        contents.send("splitpage:draft-flush", reqId, keep === true, fileCopyMode);
      } catch {
        pendingDraftFlushes.delete(reqId);
        clearTimeout(timer);
        resolve({ ok: false, code: "NO_TAB" });
      }
    }
    const waking = suspension.exclude(contents);
    if (waking) void waking.then(send);
    else send();
  });
}

const desktopState = createDesktopStateStore({
  filePath: () => path.join(app.getPath("userData"), "desktop-state.json"),
  pathKey,
  shared: { identity: readSharedScriptIdentity, entry: readSharedScriptCatalogueEntry },
  onWriteError: (err) => {
    if (TEST_MODE) process.stderr.write(`[splitpage] desktop-state write failed: ${err && (err as Error).stack || err}\n`);
  }
});

const recents = createRecents({ store: desktopState, pathKey, fileIds, shared: COLLAB_UI && sharedScriptKey });
const fileCopies = COLLAB_UI ? (() => {
  const { createSharedFileCopies }: { createSharedFileCopies: typeof CreateSharedFileCopies } = require("./shared-file-copy.ts");
  return createSharedFileCopies(desktopState, fileIds, async absPath => !!tabOnFile(absPath), fileKeys);
})() : undefined;
const shareSources = new WeakMap<Electron.WebContents, { id: string; record: SharedFileRecord; complete: boolean }>();
const sharedRecoveryAttempts = new WeakMap<DesktopMainTab, object>();

const unreachableTabs = createUnreachableTabs({
  WebContentsView, background: backgroundColorForTheme, tabs, windowsById, fileKeys, tabOnFile,
  noteRecent: noteRecentDocumentAndPersist, restoreNotice, layoutWindow,
  activateTab, createTab, destroyTabView, unindexTabSource, persistShellState, hasDraft: (id) => !!draftStore?.hasDraft(id),
  openView: (tab, w) => attachTabView(tab, w, createTabView()), letGoOfPage, payloadForSource, contentShown, pushShellState
});

const crashedTabs = createCrashedTabs({
  WebContentsView, background: backgroundColorForTheme, windowsById,
  closing: () => isQuitConfirmed() || isSessionEnding(),
  payloadForSource, layoutWindow, activateTab, applyWindowTitle, pushShellState
});

const { hadPriorSession, isRestoringSession, restoreSessionAtLaunch, registerActivate } = createSessionRestore({
  app, BrowserWindow, desktopState, draftStore: () => draftStore, draftsList, tabs, windowsById, pathToTabId,
  claimRoutingKey, unreachableTabs, createTabWindow, createTab, activateTab, liveWindows, firstWindowRecord, payloadForSource,
  routeLaunchFile, argvFilesToOpen, persistShellState,
  restoreShared: COLLAB_UI,
  canRestoreShared: source => COLLAB_UI && !!retainedSharedScript(source),
  reservedForCopy: absPath => !!fileCopies?.reserved(absPath)
});

function noteRecentDocumentAndPersist(absPath: unknown, title: string) {
  if (!recents.note(absPath, title)) return;
  if (sessionWritesAreFrozen() || isRestoringSession() || !windowsById.size) recents.persist();
  else persistShellState();
}

function shellStateAsV2() {
  const windows = [];
  for (const w of windowsById.values()) {
    if (!w.win || w.win.isDestroyed()) continue;
    const rows = [];
    const activeTabId = w.activeTabId && draftStore ? draftStore.activeDraftId(w.activeTabId) : w.activeTabId;
    for (const tabId of w.tabIds) {
      const tab = tabs.get(tabId);
      if (!tab) continue;
      const shared = COLLAB_UI ? tab.shared : undefined;
      if (!shared && tab.source.kind === "blank" && !draftsHasDraft(tabId)) continue;
      rows.push({ tabId: draftStore?.activeDraftId(tabId) ?? tabId, source: normalizeTabSource(tab.source, readSharedScriptIdentity), lastKnownTitle: tab.title || "", ...(shared && { shared }) });
    }
    if (!rows.length) {
      const active = tabs.get(w.activeTabId);
      rows.push({ tabId: activeTabId, source: { kind: "blank" }, lastKnownTitle: (active && active.title) || "" });
    }
    windows.push({
      windowId: w.id,
      bounds: normalizeBounds(w.bounds),
      maximized: !!w.maximized,
      activeTabId,
      tabs: rows
    });
  }
  return { version: DESKTOP_STATE_VERSION, windows, recents: recents.list() };
}

function persistShellState() {
  if (sessionWritesAreFrozen() || isRestoringSession()) return Promise.resolve(false);
  if (!windowsById.size) return Promise.resolve(false);
  return desktopState.write((current) => ({ ...current, ...shellStateAsV2() }));
}

const HISTORY_DESKTOP_CAP_BYTES = 500 * 1024 * 1024;

function historyCapBytes() {
  if (TEST_MODE) {
    const n = Number(process.env.SPLITPAGE_TEST_HISTORY_CAP_BYTES);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return HISTORY_DESKTOP_CAP_BYTES;
}

const HISTORY_TEST_FAULT = TEST_MODE ? String(process.env.SPLITPAGE_TEST_HISTORY_FAULT || "") : "";

function historyTestKill() {
  process.kill(process.pid, "SIGKILL");
}

function historyTestBackendHooks() {
  if (HISTORY_TEST_FAULT !== "exit-after-body") return undefined;
  return { afterBodyPut: historyTestKill };
}

function historyWithEnospcFault(backend: ReturnType<typeof createHistoryFsBackend>): NonNullable<NonNullable<Parameters<typeof createHistoryStore>[0]>["backend"]> {
  let armed = HISTORY_TEST_FAULT;
  const enospc = () => {
    if (armed === "enospc-once") armed = "";
    else if (armed !== "enospc-always") return;
    const err: NodeJS.ErrnoException = new Error("Injected ENOSPC");
    err.code = "enospc";
    throw err;
  };
  return {
    get name() { return backend.name; },
    get persistent() { return backend.persistent; },
    get readOnly() { return backend.readOnly; },
    exclusive: (fn, o) => backend.exclusive((tx) => fn(Object.assign({}, tx, {
      put: async (sha: string, text: string) => { enospc(); return tx.put(sha, text); }
    })), o)
  };
}

let historyStore: ReturnType<typeof createHistoryStore> | null = null;

const historyHolds: Map<number, { docId: string; id: string }[]> = new Map();

function historyAllHolds() {
  const out = [];
  for (const held of historyHolds.values()) out.push(...held);
  return out;
}

function historyProtectList(protect: unknown) {
  const out: { docId: string; id: string }[] = [];
  if (!Array.isArray(protect)) return out;
  for (const p of protect.slice(0, 200)) {
    if (!p || typeof p !== "object") continue;
    const docId: string = typeof p.docId === "string" ? p.docId : "";
    const id: string = typeof p.id === "string" ? p.id : "";
    if (!(docId === HISTORY_OLDER_KEY || DOC_ID_RE.test(docId)) || !HISTORY_SNAP_ID_RE.test(id)) continue;
    out.push({ docId, id });
  }
  return out;
}

const HISTORY_V1_BACKUP_DIR = "v1-backup";
const HISTORY_V1_BACKUP_DELAY_MS = 3000;

function removeHistoryV1Backup(historyDir: string) {
  const target = path.join(historyDir, HISTORY_V1_BACKUP_DIR);
  const timer = setTimeout(() => {
    fsp.rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch((err) => {
      if (TEST_MODE) process.stderr.write(`[splitpage] history v1-backup not removed (next launch tries again): ${err && (err as Error).stack || err}\n`);
    });
  }, HISTORY_V1_BACKUP_DELAY_MS);
  if (timer && typeof timer.unref === "function") timer.unref();
}

function initHistoryStore() {
  const historyDir = path.join(app.getPath("userData"), "history");
  const backend = createHistoryFsBackend({
    dir: historyDir,
    fs, fsp, path, crypto, projectHistoryBucket,
    testHooks: historyTestBackendHooks()
  });
  historyStore = createHistoryStore({
    backend: /^enospc-/.test(HISTORY_TEST_FAULT) ? historyWithEnospcFault(backend) : backend,
    now: Date.now,
    hashText: (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex"),
    capBytes: historyCapBytes,
    maxBodyBytes: HISTORY_MAX_BODY_BYTES,
    holds: historyAllHolds
  });
  backend.open().then((r) => {
    if (!r.readOnly) removeHistoryV1Backup(historyDir);
  }, (err) => {
    if (TEST_MODE) process.stderr.write(`[splitpage] history open failed: ${err && (err as Error).stack || err}\n`);
  });
}

type MainHistoryMeta = NonNullable<NonNullable<Awaited<ReturnType<ReturnType<typeof createHistoryStore>["get"]>>>["meta"]>;
function historyWireMeta<M extends DesktopWireHistoryMeta | null | undefined>(m: M): M extends DesktopWireHistoryMeta ? DesktopWireHistoryMeta : M;
function historyWireMeta(m: DesktopWireHistoryMeta | null | undefined) {
  if (!m || typeof m !== "object") return m;
  const out: DesktopWireHistoryMeta & Partial<Pick<MainHistoryMeta, "docId">> = Object.assign({}, m);
  delete out.docId;
  return out;
}

let blobStore: ReturnType<typeof createBlobStore> | null = null;

function initBlobStore() {
  try {
    blobStore = createBlobStore({ dir: path.join(app.getPath("userData"), "blobs"), fs, fsp, path, crypto });
    return blobStore.init();
  } catch (err) {
    blobStore = null;
    if (TEST_MODE) process.stderr.write(`[splitpage] blob store unavailable: ${err && (err as Error).stack || err}\n`);
    return null;
  }
}

function readAppVersion() {
  try { return fs.readFileSync(path.join(APP_ROOT, "VERSION"), "utf8").trim(); } catch { return app.getVersion(); }
}

function updateApiUrl() {
  return (TEST_MODE && process.env.SPLITPAGE_UPDATE_API) || DEFAULT_UPDATE_API;
}

let updateDownloadSession: Electron.Session | null = null;

function fetchUpdateFile(url: string, signal: AbortSignal) {
  if (!updateDownloadSession) {
    const apiUrl = updateApiUrl();
    updateDownloadSession = session.fromPartition("splitpage-update-download", { cache: false });
    // why: net.fetch follows redirects without reporting them, so each hop is checked before it is requested
    updateDownloadSession.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !isAllowedDownloadHop(details.url, apiUrl, TEST_MODE) });
    });
  }
  return updateDownloadSession.fetch(url, { headers: { "User-Agent": "splitpage-desktop" }, signal });
}

async function fetchPublishedChecksum(assets: Parameters<typeof findChecksumsAsset>[0], assetName: Parameters<typeof checksumFor>[1], signal: AbortSignal) {
  const entry = findChecksumsAsset(assets, updateApiUrl(), TEST_MODE);
  if (!entry) return null;
  const url = (entry as Record<string, unknown>).browser_download_url;
  if (typeof url !== "string") return null;
  try {
    const res = await fetchUpdateFile(url, signal);
    if (!res.ok) return null;
    return checksumFor(await res.text(), assetName);
  } catch { }
  return null;
}

let updateStatus: DesktopWireUpdateStatus = {
  version: readAppVersion(),
  checking: !SKIP_UPDATE_CHECK,
  latest: null,
  updateAvailable: false,
  desktop: true,
  canInstall: false,
  releaseUrl: null,
  download: { state: "idle", received: 0, total: 0, error: null }
};

let updateAsset: ReturnType<typeof pickUpdateAsset> = null;
let updateAssets: Parameters<typeof pickUpdateAsset>[0] = [];
let originalImage: Promise<UpdateRelease.VerifiedInstaller["image"]> | null = null;
let updateFile: UpdateRelease.VerifiedInstaller | null = null;
let updateDownloadPromise: Promise<DesktopIpcResult<"splitpage:update-download">> | null = null;
const UPDATE_CHECK_TIMEOUT_MS = 30_000;
const UPDATE_DOWNLOAD_IDLE_MS = 60_000;

function updateDir() {
  return path.join(app.getPath("userData"), "updates");
}

function broadcastUpdateStatus() {
  for (const tab of tabs.values()) {
    if (!tab.view || tab.view.webContents.isDestroyed()) continue;
    try { tab.view.webContents.send("splitpage:update-status", updateStatus); } catch { }
  }
}

function setUpdateStatus(patch: Partial<DesktopWireUpdateStatus>) {
  updateStatus = { ...updateStatus, ...patch };
  broadcastUpdateStatus();
}

function setDownloadState(patch: Partial<DesktopWireUpdateStatus["download"]>) {
  setUpdateStatus({ download: { ...updateStatus.download, ...patch } });
}

async function checkForUpdate() {
  if (SKIP_UPDATE_CHECK) return;
  originalImage ??= runningAppImage(app.isPackaged, { env: process.env, execPath: process.execPath }, fsp).catch(() => null);
  const current = readAppVersion();
  const apiUrl = updateApiUrl();
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new Error("the update check timed out")), UPDATE_CHECK_TIMEOUT_MS);
  try {
    const res = await net.fetch(apiUrl, {
      headers: { "Accept": "application/vnd.github+json", "User-Agent": "splitpage-desktop" },
      signal: timeout.signal
    });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    const body = await res.json() as Record<string, unknown>;
    if (typeof body.tag_name !== "string" || !body.tag_name
      || !hasReleaseAssets(body.assets, apiUrl, TEST_MODE, body.tag_name)) throw new Error("the release has no valid assets");
    if (!isAllowedReleaseUrl(body.html_url, apiUrl, TEST_MODE)) throw new Error("the release has an untrusted page URL");
    const latest = String(body.tag_name || body.name || "").replace(/^v/, "").trim();
    const newer = !!latest && compareVersions(latest, current) > 0;
    updateAssets = Array.isArray(body.assets) ? body.assets : [];
    updateAsset = newer ? pickUpdateAsset(updateAssets, { platform: process.platform, arch: process.arch, apiUrl, testMode: TEST_MODE }) : null;
    setUpdateStatus({
      version: current,
      checking: false,
      latest,
      updateAvailable: newer,
      canInstall: !!updateAsset,
      releaseUrl: body.html_url || null,
      error: undefined
    });
  } catch (err) {
    updateAsset = null;
    updateAssets = [];
    setUpdateStatus({
      version: current,
      latest: null,
      updateAvailable: false,
      canInstall: false,
      releaseUrl: null,
      checking: false,
      error: ((timeout.signal.aborted ? timeout.signal.reason : err) as Error).message
    });
  } finally {
    clearTimeout(timer);
  }
}

function downloadUpdate(): Promise<DesktopIpcResult<"splitpage:update-download">> {
  if (updateDownloadPromise) return updateDownloadPromise;
  if (updateStatus.download.state === "ready" && updateFile) {
    return Promise.resolve({ ok: true, state: "ready" });
  }
  const asset = updateAsset;
  const assets = updateAssets;
  if (!asset) return Promise.resolve({ ok: false, error: "no-installer" });
  if (!isAllowedDownloadHost(asset.url, updateApiUrl(), TEST_MODE)) return Promise.resolve({ ok: false, error: "bad-url" });

  const stalled = new AbortController();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const stillReceiving = () => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => stalled.abort(new Error("the download stopped receiving data")), UPDATE_DOWNLOAD_IDLE_MS);
  };

  let partial: string | null = null;
  updateDownloadPromise = (async (): Promise<DesktopIpcResult<"splitpage:update-download">> => {
    const running = await runningAppImage(app.isPackaged, { env: process.env, execPath: process.execPath }, fsp).catch(() => null);
    const target = await prepareUpdateTarget(updateDir(), asset.name, running, fsp);

    updateFile = null;
    setDownloadState({ state: "downloading", received: 0, total: asset.size || 0, error: null });
    if (!asset.digest) throw new Error("this release has no valid SHA-256 asset digest, so it is not being installed");

    stillReceiving();
    const res = await fetchUpdateFile(asset.url, stalled.signal);
    stillReceiving();
    let reader: ReturnType<NonNullable<typeof res.body>["getReader"]> | null = null;
    let finished = false;
    try {
      if (!res.ok) throw new Error(`download failed: ${res.status} ${res.statusText}`);
      const declared = asset.size;
      const contentLength = res.headers.get("content-length");
      if (contentLength !== null && Number(contentLength) !== declared) {
        throw new Error("the download Content-Length does not match the release size");
      }

      const hash = crypto.createHash("sha256");
      const handle = await fsp.open(target, "wx");
      partial = target;
      let received = 0;
      let lastReport = 0;
      try {
        reader = (res.body as NonNullable<typeof res.body>).getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) { finished = true; break; }
          const buf = Buffer.from(value);
          if (buf.length > declared - received) {
            throw new Error("the download exceeds the release size");
          }
          for (let offset = 0; offset < buf.length;) {
            const { bytesWritten } = await handle.write(buf.subarray(offset));
            if (bytesWritten === 0) throw new Error("the download could not be written completely");
            offset += bytesWritten;
          }
          hash.update(buf);
          received += buf.length;
          stillReceiving();
          const now = Date.now();
          if (now - lastReport > 200) { lastReport = now; setDownloadState({ received }); }
        }
      } finally {
        await handle.close();
      }
      setDownloadState({ received });

      if (received !== declared) {
        throw new Error(`download is ${received} bytes, expected ${declared} — it was cut short`);
      }
      const digest = hash.digest("hex");
      if (asset.digest !== digest) {
        throw new Error("the download does not match the SHA-256 asset digest published for it");
      }
      const published = await fetchPublishedChecksum(assets, asset.name, stalled.signal);
      if (!published) {
        throw new Error("this release has no published checksum, so it is not being installed");
      }
      if (published !== digest) {
        throw new Error("the download does not match the checksum published for it");
      }

      updateFile = { path: target, digest, image: await originalImage };
      setDownloadState({ state: "ready", error: null, verified: true });
      return { ok: true, state: "ready" };
    } finally {
      try {
        if (!finished) await (reader ? reader.cancel() : res.body?.cancel());
      } catch { }
      reader?.releaseLock();
    }
  })().catch(async (err): Promise<DesktopIpcResult<"splitpage:update-download">> => {
    const message = ((stalled.signal.aborted ? stalled.signal.reason : err) as Error).message;
    updateFile = null;
    if (partial) await fsp.rm(partial, { force: true }).catch(() => {});
    setDownloadState({ state: "failed", error: message });
    return { ok: false, error: "download-failed", message };
  }).finally(() => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    updateDownloadPromise = null;
  });

  return updateDownloadPromise;
}

function startInstallerNow(event: { preventDefault: () => void }, handover: DesktopQuitHandover): DesktopIpcResult<"splitpage:update-install"> {
  if (!updateFile) { handover.noInstaller(); return { ok: false, error: "not-downloaded" }; }
  const running = { env: process.env, execPath: process.execPath };
  return installWhileQuitting(event, { app, shell, dialog, spawn, files: fsp, running, handover }, updateFile, process.platform);
}

function runUpdateInstaller(): Promise<DesktopIpcResult<"splitpage:update-install">> {
  if (updateStatus.download.state !== "ready" || !updateFile) {
    return Promise.resolve({ ok: false, error: "not-downloaded" });
  }
  if (!fs.existsSync(updateFile.path)) {
    setDownloadState({ state: "idle", received: 0, error: null });
    updateFile = null;
    return Promise.resolve({ ok: false, error: "not-downloaded" });
  }
  if (TEST_MODE) return Promise.resolve({ ok: true, testMode: true });

  return quitToInstall(() => setDownloadState({ state: "ready" }));
}

const videoEmbed: typeof VideoEmbed = require(path.join(SHARED_ROOT, "video-embed.ts"));
const bundleCopier = createBundleCopier({ bundleFiles: videoEmbed });
const savePicks = createSavePicks(fileKeys);
const bundleJobs = createBundleJobs({
  copier: bundleCopier,
  exporter: createBundleExporter({ bundleFiles: videoEmbed, publisher: bundleCopier }),
  allow: videoEmbed.ATTACHABLE_FILE,
  scriptOfTab: (tabId: string) => {
    const tab = tabs.get(tabId);
    return tab && tab.source.kind === "file" && typeof tab.source.absPath === "string" ? tab.source.absPath : null;
  },
  pathOf: (fileId: string) => {
    const found = fileIds.pathOf(fileId);
    return typeof found === "string" && found ? found : null;
  },
  namesInProject: videoEmbed.bundledNamesInProject
});

const VIDEO_TEST_BASES = TEST_MODE && process.env.SPLITPAGE_TEST_VIDEO_BASE
  ? (() => {
      const base = String(process.env.SPLITPAGE_TEST_VIDEO_BASE).replace(/\/+$/, "");
      const out: Record<string, string> = {};
      for (const k of Object.keys(videoEmbed.VIDEO_HOSTS)) out[k] = base + "/" + k;
      return out;
    })()
  : null;

const YOUTUBE_EMBED_REFERER = "https://com.retrogorilla.splitpage/";

function videoThumbnail(host: DesktopIpcArgs<"splitpage:video-thumbnail">[0], ref: DesktopIpcArgs<"splitpage:video-thumbnail">[1]): Promise<DesktopIpcResult<"splitpage:video-thumbnail">> {
  const v = videoEmbed.parseVideoRef(host, ref);
  if (!v) return Promise.resolve({ ok: false, code: "BAD_REF" });
  return videoEmbed.fetchVideoThumbnail(v, { fetch: globalThis.fetch, bases: VIDEO_TEST_BASES || undefined }).then((res) => {
    if (TEST_MODE) process.stderr.write("[splitpage] video-thumbnail " + host + " " + (res.ok ? "ok" : res.code) + "\n");
    return res.ok ? { ok: true, bytes: res.bytes, mime: res.mime } : { ok: false, code: res.code };
  });
}

function installPlayerReferer(ses: Electron.Session) {
  const embedPrefix = (VIDEO_TEST_BASES ? VIDEO_TEST_BASES.youtubePlayer : videoEmbed.VIDEO_HOSTS.youtubePlayer) + "/embed/";
  const filter = { urls: [embedPrefix + "*"] };
  ses.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
    const headers = details.requestHeaders || {};
    const hasReferer = Object.keys(headers).some((k) => k.toLowerCase() === "referer");
    const fromTab = details.resourceType === "subFrame" && typeof details.webContentsId === "number" &&
      webContentsIdToTabId.has(details.webContentsId);
    if (!hasReferer && fromTab && details.url.startsWith(embedPrefix)) headers.Referer = YOUTUBE_EMBED_REFERER;
    callback({ requestHeaders: headers });
  });
}

let appCspHeader: string | null = null;

async function readAppCsp() {
  if (appCspHeader !== null) return appCspHeader;
  appCspHeader = "";
  try {
    const html = await fsp.readFile(path.join(APP_ROOT, "index.html"), "utf8");
    const m = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/i.exec(html.slice(0, 20000));
    if (m) appCspHeader = m[1] + "; frame-ancestors 'none'";
  } catch { }
  return appCspHeader;
}

const TABSTRIP_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'"
].join("; ");

function registerProtocol() {
  protocol.handle("splitpage", async (request) => {
    let url;
    try { url = new URL(request.url); } catch { return new Response("bad url", { status: 400 }); }
    if (relaySetup && url.hostname !== "app" && url.hostname !== "tabstrip") {
      const response = await relaySetup.serve(url, request.method);
      if (response) return response;
    }
    const pathname = decodeURIComponent(url.pathname);

    if (url.hostname === "tabstrip") {
      const stripEntry = TABSTRIP_ALLOWLIST[pathname === "/" ? "/index.html" : pathname];
      if (!stripEntry) return new Response("not found", { status: 404 });
      const stripPath = path.join(TABSTRIP_ROOT, stripEntry.file);
      if (!stripPath.startsWith(TABSTRIP_ROOT)) return new Response("not found", { status: 404 });
      try {
        const buf = await fsp.readFile(stripPath);
        return new Response(buf, {
          status: 200,
          headers: { "content-type": stripEntry.type, "content-security-policy": TABSTRIP_CSP }
        });
      } catch {
        return new Response("not found", { status: 404 });
      }
    }

    if (url.hostname !== "app") return new Response("not found", { status: 404 });

    if (pathname === "/update-status.json") {
      return new Response(JSON.stringify(updateStatus), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }

    const key = pathname === "/" ? "/index.html" : pathname;
    const entry = STATIC_ALLOWLIST[key];
    if (!entry) return new Response("not found", { status: 404 });

    const absPath = path.join(APP_ROOT, entry.file);
    if (!absPath.startsWith(APP_ROOT)) return new Response("not found", { status: 404 });
    try {
      const buf = await fsp.readFile(absPath);
      const headers: Record<string, string> = { "content-type": entry.type };
      const csp = await readAppCsp();
      if (csp) headers["content-security-policy"] = csp;
      return new Response(buf, { status: 200, headers });
    } catch {
      return new Response("not found", { status: 404 });
    }
  });
}

const themeChoice = createThemeChoice({ filePath: () => path.join(app.getPath("userData"), "theme.json") });

function backgroundColorForTheme() {
  return backgroundColorFor(nativeTheme.shouldUseDarkColors);
}

function onScreenBounds(b: Electron.Rectangle | null | undefined) {
  return reachableBounds(b, screen.getAllDisplays());
}

function titleBarOverlayColors() {
  return titleBarOverlayFor(nativeTheme.shouldUseDarkColors, TITLEBAR_H);
}

function keepToOrigin(contents: Electron.WebContents, prefix: string) {
  contents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (url.startsWith(prefix)) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
}

function createTabWindow(restoreSpec?: Partial<Pick<ReturnType<ReturnType<typeof createDesktopStateStore>["read"]>["windows"][number], "windowId" | "bounds" | "maximized">> & Pick<Electron.BrowserWindowConstructorOptions, "x" | "y">): DesktopMainWindow {
  const spec = restoreSpec || {};
  const saved = onScreenBounds(normalizeBounds(spec.bounds)) || (windowsById.size ? null : onScreenBounds(desktopState.read().windows[0]?.bounds));
  const iconPath = app.isPackaged ? undefined : path.join(__dirname, "build", "icon.ico");

  const win = new BrowserWindow({
    width: saved ? saved.width : 1400,
    height: saved ? saved.height : 900,
    x: saved ? saved.x : (typeof spec.x === "number" ? spec.x : undefined),
    y: saved ? saved.y : (typeof spec.y === "number" ? spec.y : undefined),
    minWidth: MIN_WINDOW_W,
    minHeight: MIN_WINDOW_H,
    backgroundColor: backgroundColorForTheme(),
    show: false,
    skipTaskbar: TEST_MODE,
    title: "Splitpage",
    icon: iconPath,
    titleBarStyle: "hidden",
    titleBarOverlay: titleBarOverlayColors(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "tabstrip-preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      backgroundThrottling: !TEST_MODE || Number(process.env.SPLITPAGE_TEST_TAB_SUSPEND_MS) > 0
    }
  });

  // why: on a scaled display the constructor makes a framed window some pixels larger than asked, setBounds does not
  if (saved) win.setBounds(saved);

  const windowId = mintUniqueWindowId(spec.windowId);
  const rec: DesktopMainWindow = {
    id: windowId,
    win,
    tabIds: [],
    activeTabId: null,
    boundsSaveTimer: null,
    bounds: saved ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height } : null,
    seenBounds: win.getBounds(),
    maximized: !!spec.maximized
  };
  windowsById.set(windowId, rec);
  if (lastFocusedWindowId === null) lastFocusedWindowId = windowId;

  const setBehind = (behind: boolean) => { rec.behind = behind; pushShellState(windowId); };
  windowReveal.hold(win, rec.maximized, () => setBehind(true));
  win.webContents.on("did-fail-load", () => windowReveal.now(win, "failed"));

  win.loadURL("splitpage://tabstrip/index.html");

  keepToOrigin(win.webContents, "splitpage://tabstrip/");

  win.on("focus", () => {
    lastFocusedWindowId = windowId;
    setBehind(false);
  });
  win.on("blur", () => setBehind(true));

  win.on("resize", () => { layoutWindow(windowId); scheduleBoundsSave(windowId); });
  win.on("move", () => scheduleBoundsSave(windowId));
  win.on("enter-full-screen", () => layoutWindow(windowId));
  win.on("leave-full-screen", () => {
    pageFullScreen.windowLeft(windowId);
    layoutWindow(windowId);
  });
  win.on("maximize", () => {
    rec.maximized = true;
    layoutWindow(windowId);
    persistShellState();
  });
  win.on("unmaximize", () => {
    rec.maximized = false;
    noteBounds(rec);
    layoutWindow(windowId);
    persistShellState();
  });

  win.on("close", saveFinalPlaces);
  win.on("session-end", saveFinalPlaces);
  attachWindowClose(win, rec);

  win.on("closed", () => {
    clearTimeout(rec.boundsSaveTimer as ReturnType<typeof setTimeout> | undefined);
    for (const tabId of rec.tabIds.slice()) {
      const view = tabs.get(tabId)?.view;
      forgetTab(tabId);
      // why: a page outlives the window it was shown in, and would keep its locks and its sync running unseen
      if (view) closeTabPage(view);
    }
    windowsById.delete(windowId);
    if (lastFocusedWindowId === windowId) {
      const next = windowsById.keys().next();
      lastFocusedWindowId = next.done ? null : next.value;
    }
    persistShellState();
  });

  return rec;
}

function windowRecordFor(windowId: string | null | undefined) {
  return windowsById.get(windowId) || (lastFocusedWindowId ? windowsById.get(lastFocusedWindowId) : null) || firstWindowRecord();
}

// why: a window that is closing would take the file with it, so another one gets it, or the close is called off
function windowForOpening(windowId: string | null | undefined) {
  const w = windowRecordFor(windowId);
  if (!w?.closeKeepingDrafts) return w;
  const open = [...windowsById.values()].find((other) => !other.closeKeepingDrafts && !other.win.isDestroyed());
  if (!open) w.closeKeepingDrafts = false;
  return open ?? w;
}

function forgetTab(tabId: string | undefined) {
  const tab = tabs.get(tabId);
  if (!tab) return;
  pageFullScreen.leave(tabId);
  tabCommands.remember(tab);
  unindexTabSource(tab);
  if (tab.webContentsId !== null) {
    webContentsIdToTabId.delete(tab.webContentsId);
    historyHolds.delete(tab.webContentsId);
  }
  tabs.delete(tabId);
  voice.forgetTab(tabId);
  bundleJobs.forgetTab(tabId as string);
  savePicks.forgetTab(tabId as string);
  const w = windowsById.get(tab.windowId);
  if (w) {
    const i = (w.tabIds as readonly (string | undefined)[]).indexOf(tabId);
    if (i !== -1) w.tabIds.splice(i, 1);
    if (w.activeTabId === tabId) {
      w.activeTabId = w.tabIds.length ? w.tabIds[Math.max(0, Math.min(i, w.tabIds.length - 1))] as string : null;
    }
  }
  unreachableTabs.drop(tabId);
  crashedTabs.drop(tabId);
  restoreNotice.retarget(tabId, w);
}

function createTabView(): Electron.WebContentsView {
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(COLLAB_UI ? DESKTOP_BUILD : __dirname, "preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      backgroundThrottling: !TEST_MODE || Number(process.env.SPLITPAGE_TEST_TAB_SUSPEND_MS) > 0
    }
  });
  view.setBackgroundColor(backgroundColorForTheme());
  return view;
}

function attachTabView(tab: DesktopMainTab, w: DesktopMainWindow, view: Electron.WebContentsView) {
  tab.view = view;
  tab.webContentsId = view.webContents.id;
  tab.firstTabOfLaunch = !firstTabCreated;
  webContentsIdToTabId.set(view.webContents.id, tab.id);
  w.win.contentView.addChildView(view);
  wireTabView(tab, view);
  view.webContents.loadURL(`splitpage://app/index.html?tab=${tab.id}`);
  firstTabCreated = true;
}

function createTab(windowId: string, opts?: Partial<Pick<DesktopMainTab, "source" | "launchIntent" | "pendingPayload" | "shared" | "title">> & { tabId?: string | undefined; index?: unknown; deferred?: boolean }): DesktopMainTab | null {
  const w = windowsById.get(windowId);
  if (!w || w.win.isDestroyed()) return null;
  const o = opts || {};
  const source = normalizeTabSource(o.source, COLLAB_UI ? readSharedScriptIdentity : undefined);
  if (source.kind === "shared" && focusSharedTab(sharedScriptKey(source))) return null;
  if (source.kind === "file" && typeof source.absPath === "string" && fileCopies?.reserved(source.absPath)) return null;
  const tabId = mintUniqueTabId(o.tabId);

  const view = o.deferred ? null : createTabView();

  const tab: DesktopMainTab = {
    id: tabId,
    windowId,
    view: null,
    webContentsId: null,
    source,
    ...(COLLAB_UI && o.shared && { shared: o.shared }),
    fileId: null,
    title: o.title ?? "",
    dirty: false,
    pristine: o.launchIntent?.type !== "restore-draft",
    docId: null,
    launchIntent: o.launchIntent || { type: "blank" },
    ready: false,
    pendingPayload: o.pendingPayload || null,
    reloadTimes: [],
    crashedNotReloaded: false
  };

  tabs.set(tabId, tab);
  indexTabSource(tab);

  const at = typeof o.index === "number" ? Math.max(0, Math.min(o.index, w.tabIds.length)) : w.tabIds.length;
  w.tabIds.splice(at, 0, tabId);

  if (view) {
    attachTabView(tab, w, view);
    activateTab(tabId);
  }
  persistShellState();
  return tab;
}

function wireTabView(tab: DesktopMainTab, view: Electron.WebContentsView) {
  const contents = view.webContents;
  const tabId = tab.id;

  // why: renderer-only actions can start work that main has no reliable way to track
  contents.on("before-input-event", () => { void suspension.exclude(contents); });
  contents.on("before-mouse-event", (_event, input) => {
    if (input.type === "mouseDown" || input.type === "mouseUp") void suspension.exclude(contents);
  });
  contents.on("audio-state-changed", (event) => {
    if (event.audible) void suspension.exclude(contents);
  });
  contents.on("will-navigate", () => { void suspension.exclude(contents); });
  contents.on("enter-html-full-screen", () => pageFullScreen.entered(tab, contents));
  contents.on("leave-html-full-screen", () => pageFullScreen.exited(tabId));

  keepToOrigin(contents, "splitpage://app/");

  contents.on("context-menu", (event, params) => {
    contextMenus.popup(pageMenuTemplate(contents, params), windowsById.get(tab.windowId)?.win);
  });

  contents.on("will-prevent-unload", (event) => {
    const w = windowsById.get(tab.windowId);
    if (isQuitConfirmed() || isSessionEnding()
        || (w && closeConfirmedWindows.has(w.win)) || closeConfirmedTabViews.has(view)) {
      event.preventDefault();
      return;
    }
    const answer = consumeTestDialogAnswer();
    let leave;
    if (answer === "confirm") leave = true;
    else if (answer === "cancel") leave = false;
    else {
      const choice = dialog.showMessageBoxSync(w ? w.win : undefined, {
        type: "warning",
        buttons: ["Leave without saving", "Stay"],
        defaultId: 1,
        cancelId: 1,
        title: "Splitpage",
        message: "You have unsaved changes",
        detail: "If you leave now, your changes will be lost."
      });
      leave = choice === 0;
    }
    if (leave) event.preventDefault();
  });

  const showWindow = () => {
    const w = windowsById.get(tab.windowId);
    if (w && w.activeTabId === tabId) windowReveal.now(w.win, "failed");
  };
  contents.on("dom-ready", () => {
    const w = windowsById.get(tab.windowId);
    if (w && w.activeTabId === tabId) windowReveal.warm(w.win, contents);
  });
  contents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
    // why: -3 is a load replaced by another one, which still ends with a page to wait for
    if (isMainFrame && code !== -3) showWindow();
  });

  contents.on("render-process-gone", (_event, details) => {
    savePicks.forgetTab(tabId);
    if (details && details.reason === "clean-exit") return;
    showWindow();
    if (!tabs.has(tabId)) return;
    void suspension.exclude(contents);
    sharedRecoveryAttempts.delete(tab);
    if (draftStore && draftsHasDraft(tabId)) {
      try { draftStore.hold(tabId); } catch { }
    }

    crashedTabs.gone(tab, contents);
  });

  contents.on("did-navigate", () => {
    savePicks.forgetTab(tabId);
    if (!tabs.has(tabId)) return;
    sharedRecoveryAttempts.delete(tab);
    delete tab.openRequestId;
    tab.openedLocalFile = false;
    tab.ready = false;
    tab.sharedAttached = false;
    // why: the last page's word that it held a script would let a reloaded tab lose its file when the drive is away
    if (!draftsHasDraft(tabId)) Object.assign(tab, { pristine: true, dirty: false });
    if (draftStore) { try { draftStore.resetSeq(tabId); } catch { } }
  });

  contents.on("destroyed", () => {
    suspension.cancel(contents);
    if (tabs.get(tabId)?.view !== view) return;
    const w = windowsById.get(tab.windowId);
    forgetTab(tabId);
    if (w && !w.win.isDestroyed()) {
      if (!w.tabIds.length) {
        closeConfirmedWindows.add(w.win);
        w.win.close();
      } else {
        activateTab(w.activeTabId);
        pushShellState(w.id);
        persistShellState();
      }
    }
  });
}

function closeTabPage(view: Electron.WebContentsView) {
  closeConfirmedTabViews.add(view);
  try {
    if (!view.webContents.isDestroyed()) view.webContents.close();
  } catch { }
}

function destroyTabView(tabId: string | undefined) {
  const tab = tabs.get(tabId);
  if (!tab) return;
  const w = windowsById.get(tab.windowId);
  const view = tab.view;
  forgetTab(tabId);
  if (view) {
    try {
      if (w && !w.win.isDestroyed()) w.win.contentView.removeChildView(view);
    } catch { }
    closeTabPage(view);
  }
  if (w && !w.win.isDestroyed()) {
    if (!w.tabIds.length) {
      closeConfirmedWindows.add(w.win);
      w.win.close();
      return;
    }
    activateTab(w.activeTabId);
    pushShellState(w.id);
  }
  persistShellState();
}

function layoutWindow(windowId: string) {
  const w = windowsById.get(windowId);
  if (!w || w.win.isDestroyed()) return;
  const area = tabArea(w.win.getContentBounds(), w.win.isFullScreen(), TITLEBAR_H);
  for (const tabId of w.tabIds) {
    const tab = tabs.get(tabId);
    if (!tab) continue;
    const active = tabId === w.activeTabId;
    if (unreachableTabs.cover(tab, w, active, area) || crashedTabs.cover(tab, w, active, area)) continue;
    // why: every way a tab becomes the shown one lays its window out, so a deferred tab always gets its page here
    if (active && !tab.view) attachTabView(tab, w, createTabView());
    if (!tab.view || tab.view.webContents.isDestroyed()) continue;
    const contents = tab.view.webContents;
    if (active) {
      void suspension.wake(contents);
      tab.view.setBounds(area);
      restoreNotice.shown(tab);
    }
    tab.view.setVisible(active);
    if (!active) scheduleTabSuspension(tab);
  }
}

function scheduleTabSuspension(tab: DesktopMainTab) {
  const contents = tab.view?.webContents;
  if (!contents || contents.isDestroyed()) return;
  if (tab.dirty) { void suspension.exclude(contents); return; }
  const w = windowsById.get(tab.windowId);
  if (!w || w.activeTabId === tab.id || tab.source.kind !== "file" || !tab.openedLocalFile) return;
  const absPath = tab.source.absPath;
  if (typeof absPath !== "string" || !path.isAbsolute(absPath) || /^[\\/]{2}/.test(absPath)) return;
  suspension.idle(contents, () =>
      tabs.get(tab.id) === tab && tab.view?.webContents === contents && tab.windowId === w.id &&
      tab.source.kind === "file" && tab.source.absPath === absPath &&
      w.activeTabId !== tab.id && !w.win.isDestroyed() && !w.closeKeepingDrafts &&
      !isClosing() && !sessionWritesAreFrozen() &&
      tab.openedLocalFile === true && !!tab.fileId &&
      tab.launchIntent.type !== "restore-draft" && tab.ready && !tab.pendingPayload && !tabIsUnsaved(tab) &&
      !tab.shared && !tab.sharedAttached && !tab.crashedNotReloaded && tab.reloadTimes.length === 0 &&
      !tab.keepDraftOnClose && !tab.closeKeepingDraft && !!draftStore && !draftsHasDraft(tab.id) &&
      !tabInvokes.get(contents) && !contents.isLoading() && !contents.isCurrentlyAudible() && !bundleJobs.busy(),
    async () => (await fsp.lstat(absPath)).isFile());
}

function activateTab(tabId: string | null | undefined) {
  const tab = tabs.get(tabId);
  if (!tab) return;
  const w = windowsById.get(tab.windowId);
  if (!w || w.win.isDestroyed()) return;
  w.activeTabId = tabId as string;
  pageFullScreen.leaveOthers(w.id, tab.id);
  layoutWindow(w.id);
  applyWindowTitle(w);
  if (!TEST_MODE) {
    const page = unreachableTabs.page(tab.id) ?? crashedTabs.page(tab.id) ?? tab.view;
    try { page?.webContents.focus(); } catch { }
  }
  pushShellState(w.id);
}

function applyWindowTitle(w: DesktopMainWindow | null | undefined) {
  if (!w || w.win.isDestroyed()) return;
  const tab = tabs.get(w.activeTabId);
  const title = (tab && tab.title) || "Untitled";
  const dirty = !!(tab && tab.dirty && !tab.crashedNotReloaded);
  w.win.setTitle(dirty ? `• ${title} — Splitpage` : `${title} — Splitpage`);
  if (process.platform === "darwin") w.win.setDocumentEdited(dirty);
}

function scheduleBoundsSave(windowId: string) {
  const w = windowsById.get(windowId);
  if (!w) return;
  clearTimeout(w.boundsSaveTimer as ReturnType<typeof setTimeout> | undefined);
  w.boundsSaveTimer = setTimeout(() => {
    if (!w.win || w.win.isDestroyed()) return;
    // why: a window saved maximized is maximized only as it is shown, and reads as not maximized until then
    if (!windowReveal.waiting(w.win)) w.maximized = w.win.isMaximized();
    noteBounds(w);
    persistShellState();
  }, 400);
}

function noteBounds(w: DesktopMainWindow) {
  if (w.win.isDestroyed() || w.win.isMaximized() || w.win.isMinimized() || w.win.isFullScreen()) return false;
  const { saved, seen } = boundsToSave(w.win.getBounds(), w.seenBounds, w.bounds);
  const changed = saved !== w.bounds;
  w.bounds = saved;
  w.seenBounds = seen;
  return changed;
}

function saveFinalPlaces() {
  if (liveWindows().map(noteBounds).some(Boolean)) void persistShellState();
}

function shellStateForWindow(windowId: string) {
  const w = windowsById.get(windowId);
  if (!w) return null;
  return {
    windowId,
    activeTabId: w.activeTabId,
    ...(w.behind && { behind: true }),
    tabs: w.tabIds.map((id) => {
      const t = tabs.get(id);
      if (!t) return null;
      return {
        tabId: id,
        title: t.title || (!t.view && t.source.kind === "file" ? path.basename(String(t.source.absPath)) : "Untitled"),
        dirty: !!t.dirty && !t.crashedNotReloaded,
        crashed: !!t.crashedNotReloaded,
        pristine: !!t.pristine,
        fullPathForTooltip: t.source.kind === "file" ? t.source.absPath : null
      };
    }).filter(Boolean as unknown as (tab: NonNullable<DesktopIpcResult<"splitpage:tabstrip-get-state">>["tabs"][number] | null) => tab is NonNullable<DesktopIpcResult<"splitpage:tabstrip-get-state">>["tabs"][number])
  };
}

function pushShellState(windowId: string) {
  const w = windowsById.get(windowId);
  if (!w || w.win.isDestroyed()) return;
  try { w.win.webContents.send("splitpage:tabstrip-state", shellStateForWindow(windowId)); } catch { }
}

function deliverOpenFile(tab: DesktopMainTab, absPath: unknown) {
  if (!tab.view) return;
  const contents = tab.view.webContents;
  void suspension.wake(contents);
  tab.openedLocalFile = false;
  const id = fileIds.register(absPath);
  const requestId = ++nextOpenRequestId;
  tab.openRequestId = requestId;
  contents.send("splitpage:open-file-started", requestId);
  const current = () => tab.openRequestId === requestId && !contents.isDestroyed();
  readFileEntry(id, absPath).then((entry) => {
    if (!current()) return;
    if (fileCopies) fileIds.rememberBytes(id, entry.bytes);
    tab.fileId = id;
    contents.send("splitpage:open-file", entry, requestId);
    noteRecentDocumentAndPersist(absPath, tab.title || "");
  }, async () => {
    if (!current()) return;
    const found = await lookInTime(absPath as string);
    if (!current()) return;
    const holdsFile = tab.source.kind === "file" && pathKey(tab.source.absPath) === pathKey(absPath);
    if (holdsFile && (found === "ok" || found === "unreachable") && tab.pristine && !tab.dirty) {
      unreachableTabs.holdUnreachable(tab);
      return;
    }
    if (holdsFile) {
      unindexTabSource(tab);
      tab.source = { kind: "blank" };
      indexTabSource(tab);
      pushShellState(tab.windowId);
      persistShellState();
    }
    contents.send("splitpage:open-file-failed", { name: path.basename(String(absPath)), requestId });
  }).catch(() => { });
}

function letGoOfPage(tab: DesktopMainTab) {
  const view = tab.view;
  if (!view) return;
  webContentsIdToTabId.delete(view.webContents.id);
  historyHolds.delete(view.webContents.id);
  bundleJobs.forgetTab(tab.id);
  savePicks.forgetTab(tab.id);
  crashedTabs.drop(tab.id);
  Object.assign(tab, { view: null, webContentsId: null, ready: false, crashedNotReloaded: false });
  delete tab.openRequestId;
  try { windowsById.get(tab.windowId)?.win.contentView.removeChildView(view); } catch { }
  closeTabPage(view);
}

type OpenPathResult = (NonNullable<DesktopIpcResult<"splitpage:route-open">> & { tabId: string }) | null;
type OpenPathOptions = { fromWindowId?: string | null; fromTabId?: string };

async function routeFileCopy(record: SharedFileRecord, options?: OpenPathOptions, alias?: string): Promise<OpenPathResult> {
  if (!fileCopies) return null;
  if (alias && !await fileCopies.stillLinked(record, alias)) return routeOpenPath(alias, options);
  const w = windowRecordFor(options?.fromWindowId);
  if (!w) return null;
  if (!retainedSharedScript(record)) {
    await fileCopies.releaseOrphan(sharedScriptKey(record));
    return routeOpenPath(record.absPath, options);
  }
  const unchanged = await fileCopies.matches(record);
  if (fileCopies.forPath(record.absPath)?.docId !== record.docId) return routeOpenPath(record.absPath, options);
  if (!unchanged) {
    const answer = consumeTestDialogAnswer() ?? await dialog.showMessageBox(w.win, {
      type: "warning", title: "Splitpage", message: "The file copy changed outside Splitpage.",
      detail: "Open the shared script to keep working from your local shared copy.",
      buttons: ["Open shared script", "Cancel"], defaultId: 1, cancelId: 1, noLink: true
    }).then(result => result.response === 0 ? "confirm" : "cancel");
    if (answer !== "confirm") return { where: "cancelled", tabId: options?.fromTabId ?? w.activeTabId ?? "" };
  }
  if (fileCopies.forPath(record.absPath)?.docId !== record.docId) return { where: "cancelled", tabId: options?.fromTabId ?? w.activeTabId ?? "" };
  const opened = sharedTab(sharedScriptKey(record));
  if (opened) {
    tabCommands.cancelClose(opened);
    return { where: opened.id === options?.fromTabId ? "already-open" : "other-tab", tabId: opened.id };
  }
  const { deployment, script } = record;
  const target = windowForOpening(w.id) ?? w;
  const created = createTab(target.id, { source: { kind: "shared", deployment, script }, launchIntent: { type: "open-shared" } });
  if (created) focusWindow(target.id);
  return created ? { where: "new-tab", tabId: created.id } : null;
}

function noticeFileBeingSaved(w: DesktopMainWindow, name: string, here: boolean): void {
  dialog.showMessageBox(w.win, {
    type: "warning", buttons: ["OK"], defaultId: 0, cancelId: 0,
    message: `${name} is being saved from ${here ? "this" : "another"} tab.`,
    detail: `${here ? "This" : "That"} tab has a save to this file that has not finished. Open it again once that save is done.`
  }).catch(() => {});
}

function routeToHolder(absPath: unknown, opts?: OpenPathOptions):
  { free: string } | { free: null; answer: OpenPathResult | Promise<OpenPathResult> } {
  const copy = typeof absPath === "string" ? fileCopies?.recorded(absPath) : undefined;
  if (copy) return { free: null, answer: routeFileCopy(copy, opts) };
  const resolved = fileKeys.resolveFile(absPath);
  if (!resolved) return { free: null, answer: null };
  const linkedCopy = fileCopies?.forPath(resolved);
  if (linkedCopy) return { free: null, answer: routeFileCopy(linkedCopy, opts, resolved) };
  if (fileCopies?.reserved(resolved)) return { free: null, answer: null };

  const existing = unreachableTabs.open(tabOnFile(resolved));
  if (!existing) return { free: resolved };
  tabCommands.cancelClose(existing);
  return { free: null, answer: { where: existing.id === opts?.fromTabId ? "this-tab" : "other-tab", tabId: existing.id } };
}

function routeOpenPath(absPath: unknown, opts?: OpenPathOptions): OpenPathResult | Promise<OpenPathResult> {
  const o = opts || {};
  const held = routeToHolder(absPath, opts);
  if (held.free === null) return held.answer;
  const resolved = held.free;

  const w = windowForOpening(o.fromWindowId);
  if (!w) return null;
  const from = tabs.get(o.fromTabId);
  const asked = from?.windowId === w.id ? from : tabs.get(w.activeTabId);
  const target = asked && !asked.closeKeepingDraft && asked.source.kind === "blank" && asked.pristine && asked.ready ? asked : null;
  const saving = savePicks.savingTab(resolved, target?.id);
  if (saving) {
    noticeFileBeingSaved(w, path.basename(resolved), saving.tabId !== null && saving.tabId === o.fromTabId);
    return { where: "cancelled", tabId: o.fromTabId ?? w.activeTabId ?? "" };
  }
  if (target) {
    unindexTabSource(target);
    target.source = { kind: "file", absPath: resolved };
    indexTabSource(target);
    // why: the tab that asked through route-open opens the file itself on a this-tab answer,
    // so sending it the file as well opened it twice
    if (target.id !== o.fromTabId) deliverOpenFile(target, resolved);
    activateTab(target.id);
    focusWindow(target.windowId);
    persistShellState();
    return { where: o.fromTabId && target.id !== o.fromTabId ? "other-tab" : "this-tab", tabId: target.id };
  }

  const created = createTab(w.id, {
    source: { kind: "file", absPath: resolved },
    launchIntent: { type: "open-file" },
    pendingPayload: { kind: "open-file", absPath: resolved }
  });
  focusWindow(w.id);
  return created ? { where: "new-tab", tabId: created.id } : null;
}

function reorderTab(tabId: string | undefined, index: number | undefined) {
  const tab = tabs.get(tabId);
  if (!tab) return false;
  const w = windowsById.get(tab.windowId);
  if (!w) return false;
  const from = (w.tabIds as readonly (string | undefined)[]).indexOf(tabId);
  if (from === -1) return false;
  w.tabIds.splice(from, 1);
  const to = Math.max(0, Math.min(from < (index as number) ? (index as number) - 1 : index as number, w.tabIds.length));
  w.tabIds.splice(to, 0, tabId as string);
  pushShellState(w.id);
  persistShellState();
  return true;
}

function moveTabToWindow(tabId: string, targetWindowId: string, index: number | undefined) {
  const tab = tabs.get(tabId);
  if (!tab) return false;
  const from = windowsById.get(tab.windowId);
  const to = windowsById.get(targetWindowId);
  if (!from || !to || from === to || to.win.isDestroyed()) return false;
  pageFullScreen.leave(tabId);

  const i = from.tabIds.indexOf(tabId);
  if (i !== -1) from.tabIds.splice(i, 1);
  if (from.activeTabId === tabId) {
    from.activeTabId = from.tabIds.length ? from.tabIds[Math.max(0, Math.min(i, from.tabIds.length - 1))] as string : null;
  }

  if (tab.view) {
    try { from.win.contentView.removeChildView(tab.view); } catch { }
    to.win.contentView.addChildView(tab.view);
  }

  tab.windowId = to.id;
  const at = typeof index === "number" ? Math.max(0, Math.min(index, to.tabIds.length)) : to.tabIds.length;
  to.tabIds.splice(at, 0, tabId);

  if (!from.tabIds.length && !from.win.isDestroyed()) {
    closeConfirmedWindows.add(from.win);
    from.win.close();
  } else {
    layoutWindow(from.id);
    applyWindowTitle(from);
    pushShellState(from.id);
  }
  activateTab(tabId);
  pushShellState(to.id);
  persistShellState();
  // why: a page moved to a new window has already loaded, and will not say so again
  if (tab.ready || !tab.view || tab.crashedNotReloaded) contentShown(tab);
  return true;
}

function contentShown(tab: DesktopMainTab) {
  const w = windowsById.get(tab.windowId);
  const page = unreachableTabs.page(tab.id) ?? crashedTabs.page(tab.id) ?? tab.view;
  if (w && w.activeTabId === tab.id && page) windowReveal.contentReady(w.win, page.webContents);
}

function tearOffToNewWindow(tabId: string, screenX: number, screenY: number) {
  const tab = tabs.get(tabId);
  if (!tab) return false;
  const from = windowsById.get(tab.windowId);
  if (!from) return false;
  if (from.tabIds.length <= 1) return false;
  const normal = from.win.isDestroyed() ? { x: 0, y: 0, width: 1400, height: 900 } : from.win.getNormalBounds();
  const point = { x: Math.round(Number.isFinite(screenX) ? screenX : normal.x), y: Math.round(Number.isFinite(screenY) ? screenY : normal.y) };
  const created = createTabWindow({ bounds: tornOffBounds(normal, point, screen.getDisplayNearestPoint(point).workArea) });
  return moveTabToWindow(tabId, created.id, 0);
}

function liveWindows() {
  return [...windowsById.values()].filter((w) => w.win && !w.win.isDestroyed());
}

function cycleTab(windowId: string | null, delta: number) {
  const w = windowsById.get(windowId);
  if (!w || w.tabIds.length < 2) return;
  const i = (w.tabIds as readonly (string | null)[]).indexOf(w.activeTabId);
  const next = w.tabIds[((i === -1 ? 0 : i) + delta + w.tabIds.length) % w.tabIds.length];
  activateTab(next);
}

function focusWindow(windowId: string | null | undefined) {
  const w = windowsById.get(windowId);
  if (!w || w.win.isDestroyed()) return;
  lastFocusedWindowId = windowId as string;
  // why: a window still waiting for its page is shown, and takes focus, only once
  if (windowReveal.prefer(w.win) || TEST_MODE) return;
  if (w.win.isMinimized()) w.win.restore();
  w.win.show();
  w.win.focus();
}

function payloadForSource(source: DesktopMainTab["source"] | null | undefined): DesktopMainTab["pendingPayload"] {
  if (!source) return null;
  if (source.kind === "file") return { kind: "open-file", absPath: source.absPath };
  return null;
}

function flushPendingPayload(tab: DesktopMainTab, opts?: { force: boolean }) {
  const payload = tab.pendingPayload;
  if (!payload) return;
  if (!(opts && opts.force) && draftsHasDraft(tab.id)) return;
  tab.pendingPayload = null;
  if (payload.kind === "open-file") {
    deliverOpenFile(tab, payload.absPath);
  }
}

function routeLaunchFile(absPath: string, w = firstWindowRecord()) {
  const { free: resolved } = routeToHolder(absPath);
  if (resolved === null) return;

  const target = w ? tabs.get(w.activeTabId) : null;
  if (target && !target.closeKeepingDraft && target.source.kind === "blank" && target.pristine && !target.pendingPayload && !draftsHasDraft(target.id)) {
    target.source = { kind: "file", absPath: resolved };
    target.launchIntent = { type: "open-file" };
    target.pendingPayload = { kind: "open-file", absPath: resolved };
    indexTabSource(target);
    if (target.ready) flushPendingPayload(target);
    activateTab(target.id);
    focusWindow(target.windowId);
    return;
  }

  routeOpenPath(resolved, { fromWindowId: w ? w.id : null });
}

const { send: sendMenuCommand, deliver: deliverMenuCommand, pressShortcut: pressMenuShortcut } = createMenuCommands({
  shownTab: () => tabs.get(windowRecordFor(lastFocusedWindowId)?.activeTabId),
  openBlankTab: (windowId) => createTab(windowId, { source: { kind: "blank" }, launchIntent: { type: "blank" } }),
  keepAwake: (contents) => { void suspension.exclude(contents); }
});

function focusedWindowRecord() {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused) {
    for (const w of windowsById.values()) if (w.win === focused) return w;
  }
  return windowRecordFor(lastFocusedWindowId);
}

function buildMenu() {
  const isMac = process.platform === "darwin";

  const exportSubmenu: Electron.MenuItemConstructorOptions[] = [
    { label: "Word (.docx)", click: () => sendMenuCommand("export-docx") },
    { label: "Markdown (.md)", click: () => sendMenuCommand("export-md") },
    { label: "Markdown, two columns (.md)", click: () => sendMenuCommand("export-md-table") },
    { label: "Spreadsheet (.xlsx)", click: () => sendMenuCommand("export-xlsx") },
    { label: "Spreadsheet (.csv)", click: () => sendMenuCommand("export-csv") },
    { label: "Breakdown only (.xlsx)", click: () => sendMenuCommand("export-breakdown-xlsx") },
    { label: "Breakdown only (.csv)", click: () => sendMenuCommand("export-breakdown") },
    { label: "PDF (.pdf)", click: () => sendMenuCommand("export-pdf") },
    { type: "separator" },
    { label: "SplitShare (.html)", click: () => sendMenuCommand("export-html") },
    { label: "Splitpage script (.splitpage)", click: () => sendMenuCommand("export-splitpage") },
    { type: "separator" },
    { label: "Narration only (.docx)", click: () => sendMenuCommand("export-narration-docx") },
    { label: "Narration only (.txt)", click: () => sendMenuCommand("export-narration-txt") },
    { type: "separator" },
    { label: "Gear (.pdf)", click: () => sendMenuCommand("export-packing-gear") },
    { label: "Props (.pdf)", click: () => sendMenuCommand("export-packing-prop") },
    { type: "separator" },
    { label: "B-roll shot list (.pdf)", click: () => sendMenuCommand("export-broll-pdf") },
    { label: "B-roll shot list (.xlsx)", click: () => sendMenuCommand("export-broll-xlsx") },
    { label: "B-roll shot list (.csv)", click: () => sendMenuCommand("export-broll-csv") }
  ];

  const fileMenu: Electron.MenuItemConstructorOptions = {
    label: "File",
    submenu: [
      { label: "Save", accelerator: "CmdOrCtrl+S", click: () => sendMenuCommand("save") },
      { label: "Save a copy…", accelerator: "CmdOrCtrl+Shift+S", click: () => sendMenuCommand("save-as") },
      { label: "Create bundle…", click: () => sendMenuCommand("create-bundle") },
      { type: "separator" },
      { label: "Open…", accelerator: "CmdOrCtrl+O", click: () => sendMenuCommand("open") },
      { label: "Paste a script…", click: () => sendMenuCommand("paste") },
      { label: "Import from Google Doc link…", click: () => sendMenuCommand("gdoc-import") },
      { type: "separator" },
      { label: "Version history…", click: () => sendMenuCommand("history") },
      { type: "separator" },
      {
        label: "New Tab",
        accelerator: "CmdOrCtrl+T",
        click: () => {
          const w = focusedWindowRecord();
          if (w) createTab(w.id, { source: { kind: "blank" }, launchIntent: { type: "blank" } });
        }
      },
      { type: "separator" },
      { label: "Export…", accelerator: "CmdOrCtrl+E", registerAccelerator: false, click: () => sendMenuCommand("export") },
      { label: "Export", submenu: exportSubmenu },
      { type: "separator" },
      { label: "Settings…", click: () => sendMenuCommand("settings") },
      { type: "separator" },
      isMac ? { role: "close" } : { role: "quit", label: "Exit" }
    ]
  };

  // why: macOS text boxes undo through native key bindings, which an injected key doesn't carry,
  // so the roles stay there.
  const undoItems: Electron.MenuItemConstructorOptions[] = isMac ? [{ role: "undo" }, { role: "redo" }] : [
    { label: "Undo", accelerator: "Ctrl+Z", registerAccelerator: false, click: () => pressMenuShortcut("z") },
    { label: "Redo", accelerator: "Ctrl+Y", registerAccelerator: false, click: () => pressMenuShortcut("y") }
  ];

  const editMenu: Electron.MenuItemConstructorOptions = {
    label: "Edit",
    submenu: [
      ...undoItems,
      { type: "separator" },
      { role: "cut" },
      { role: "copy" },
      { role: "paste" },
      { role: "pasteAndMatchStyle" },
      { role: "selectAll" },
      { type: "separator" },
      {
        label: "Find & replace",
        accelerator: "CmdOrCtrl+F",
        registerAccelerator: false,
        click: () => sendMenuCommand("find")
      },
      {
        label: "Search Commands…",
        accelerator: "CmdOrCtrl+K",
        registerAccelerator: false,
        click: () => sendMenuCommand("command-menu")
      }
    ]
  };

  const viewMenu = viewMenuTemplate({ send: sendMenuCommand, packaged: app.isPackaged });

  const helpMenu: Electron.MenuItemConstructorOptions = {
    label: "Help",
    submenu: [
      { label: "User guide", accelerator: "F1", click: () => sendMenuCommand("help") },
      { label: "Take the tour", click: () => sendMenuCommand("tour") },
      { label: "Getting started…", click: () => sendMenuCommand("setup") },
      { label: "Tagging reference", click: () => sendMenuCommand("tagging-help") },
      { label: "About Splitpage", click: () => sendMenuCommand("about") }
    ]
  };

  const template: Electron.MenuItemConstructorOptions[] = isMac
    ? [{ role: "appMenu" }, fileMenu, editMenu, viewMenu, tabCommands.menu(), helpMenu]
    : [fileMenu, editMenu, viewMenu, tabCommands.menu(), helpMenu];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}


function tabStripWindowOf(event: DesktopIpcEvent) {
  for (const w of windowsById.values()) {
    if (!w.win.isDestroyed() && w.win.webContents === event.sender) return w;
  }
  return null;
}

function tabOf(event: DesktopIpcEvent) {
  const tabId = webContentsIdToTabId.get(event.sender.id);
  return tabId ? tabs.get(tabId) || null : null;
}

const relaySetup = COLLAB_UI ? (() => {
  const root = path.join(DESKTOP_BUILD, "relay-setup");
  const { APP_ORIGIN, RELAY_SETUP_ORIGIN }: DesktopChannelModule = require("./ipc-channels.ts");
  const { createRelaySetupWindow }: { createRelaySetupWindow: typeof CreateRelaySetupWindow } = require("./relay-setup-window.ts");
  const { createRelayOwner, createShareCreations }: {
    createRelayOwner: typeof CreateRelayOwner; createShareCreations: typeof CreateShareCreations
  } = require("./relay-owner.ts");
  const { createNativeReplicaFiles }: { createNativeReplicaFiles: typeof CreateNativeReplicaFiles } = require("./native-replica-files.ts");
  const setupWindow = createRelaySetupWindow(BrowserWindow, root, RELAY_SETUP_ORIGIN);
  const userData = app.getPath("userData");
  // why: only test builds accept a loopback HTTP relay, matching the test build's ws://127.0.0.1 connection policy
  const passwordPolicy: typeof LinkPassword = require(path.join(SHARED_ROOT, "link-password.ts"));
  const owner = createRelayOwner(userData, safeStorage, passwordPolicy, fetch, TEST_RELAY);
  const { createDesktopRelayAccount }: { createDesktopRelayAccount: typeof CreateDesktopRelayAccount } = require("./relay-account-store.ts");
  const accountModule: typeof RelayAccount = require(path.join(SHARED_ROOT, "relay-account.ts"));
  const account = createDesktopRelayAccount(userData, safeStorage, accountModule, APP_ORIGIN, TEST_RELAY);
  const transfer: typeof Transfer = require(path.join(SHARED_ROOT, "collaboration-transfer.ts"));
  const shares = createShareCreations(userData, owner, createNativeReplicaFiles(userData).remove, transfer);
  function tabWindow(event: DesktopIpcEvent) {
    const tab = tabOf(event);
    if (!tab || event.senderFrame !== event.sender.mainFrame) return null;
    const win = windowsById.get(tab.windowId)?.win;
    return win && !win.isDestroyed() ? win : null;
  }
  return {
    serve: setupWindow.serve,
    trusts: setupWindow.trusts,
    status: (event: DesktopIpcEvent) => tabWindow(event) ? owner.status() : { address: null },
    account: async (event: DesktopIpcEvent, ...args: DesktopIpcArgs<"splitpage:relay-account">) =>
      tabWindow(event) ? account(...args) : { kind: "failed" as const, reason: "refused" as const },
    open: async (event: DesktopIpcEvent) => {
      const parent = tabWindow(event);
      if (!parent) return false;
      try { return await setupWindow.open(parent); } catch { return false; }
    },
    test: async (event: DesktopIpcEvent) => tabWindow(event) ? owner.testConnection() : "not-configured" as const,
    clear: (event: DesktopIpcEvent) => !!tabWindow(event) && owner.clear(),
    save: (address: string, secret: string) => {
      const result = owner.save(address, secret);
      if (result === "saved") void shares.retryAbandons();
      return result;
    },
    async sharedReference(event: DesktopIpcEvent, args: DesktopIpcArgs<"splitpage:relay-owner-resume">[0]) {
      const tab = tabWindow(event) && tabOf(event);
      if (!tab) return false;
      if (!args.length) {
        const saved = sharedReferenceFor(tab);
        if (saved) sharedRecoveryAttempts.set(tab, {});
        return saved && { ...saved, reserved: tab.source.kind === "shared" };
      }
      const reference = normalizeSharedReference(args[0]);
      const previous = tab.shared;
      if ((args.length === 2 || (args.length === 3 && args[2] === "unavailable")) && args[0] === null) {
        const expected = normalizeSharedReference(args[1]);
        if (!expected) return false;
        const name = sharedScriptKey(expected);
        const source = tab.source;
        const attempt = sharedRecoveryAttempts.get(tab);
        const ownsRecovery = () => {
          if (!attempt || event.sender.isDestroyed() || !tabWindow(event) || tabOf(event) !== tab ||
            tab.source !== source || tab.sharedAttached || sharedRecoveryAttempts.get(tab) !== attempt) return false;
          const current = sharedReferenceFor(tab);
          return !!current && sharedScriptKey(current) === name && expected.address === current.address;
        };
        if (!ownsRecovery()) return false;
        if (source.kind === "shared") {
          if (args[2] === "unavailable" && fileCopies) {
            await fileCopies.releaseOrphan(name, ownsRecovery);
            if (!ownsRecovery()) return false;
          }
          void detachSharedTab(tab);
          return true;
        }
      } else if (args.length !== 1 || (!reference && args[0] !== null)) return false;
      if (reference) tab.shared = reference;
      else delete tab.shared;
      if (await persistShellState()) return true;
      if (previous) tab.shared = previous;
      else delete tab.shared;
      return false;
    },
    manageSharing: (event: DesktopIpcEvent, operation: string, name: string, lease: string, address: string, password?: string) => {
      const tab = tabWindow(event) && tabOf(event);
      const shared = tab && sharedReferenceFor(tab);
      if (!shared || name !== sharedScriptKey(shared) || address !== shared.address) {
        return { kind: "failed" as const, reason: "closed" as const };
      }
      return nativeReplicaForDevice(event.sender, ["membership", name, lease],
        record => owner.manageSharing(operation, name, address, record, password));
    },
    createShare: async (event: DesktopIpcEvent, id: string, hash: string, bytes: Uint8Array, address: string, password?: string) => {
      const tab = tabWindow(event) && tabOf(event);
      if (!tab) return { kind: "failed" as const };
      const { source, fileId, docId } = tab;
      const fingerprint = fileId ? fileIds.fingerprint(fileId) : undefined;
      const created = await shares.create(tab.id, id, hash, bytes, address, password);
      if (created.kind === "created" && source.kind === "file" && typeof source.absPath === "string" &&
          /\.(splitpage|md)$/i.test(source.absPath) && docId && DOC_ID_RE.test(docId) && fingerprint) {
        shareSources.set(event.sender, { id, complete: false, record: {
          absPath: source.absPath, docId, fingerprint, missing: 0, deployment: created.deployment, script: created.scriptId
        } });
      }
      return created;
    },
    abandonShare: (event: DesktopIpcEvent, id: string) => {
      const tab = tabWindow(event) && tabOf(event);
      return tab ? shares.abandon(tab.id, id) : false;
    },
    completeShare: async (event: DesktopIpcEvent, id: string) => {
      const tab = tabWindow(event) && tabOf(event);
      if (!tab || !await shares.complete(tab.id, id)) return false;
      const source = shareSources.get(event.sender);
      if (source?.id === id) source.complete = true;
      return true;
    },
    async recoverShares() {
      await shares.recover();
      void shares.retryAbandons();
      setInterval(() => { void shares.retryAbandons(); }, 30_000).unref();
    }
  };
})() : undefined;

const { registerIpc } = createIpcSetup({
  ipcMain, app, testMode: TEST_MODE, windowsById, relaySetup,
  beginInvoke(event, name, args) {
    if (!tabOf(event)) return;
    const contents = event.sender;
    const lookupSharedReference = name === "splitpage:relay-owner-resume" && Array.isArray(args[0]) && args[0].length === 0;
    if (!settlingTabInvokes.has(name) && !lookupSharedReference) {
      void suspension.exclude(contents);
      return;
    }
    tabInvokes.set(contents, (tabInvokes.get(contents) ?? 0) + 1);
    return () => tabInvokes.set(contents, (tabInvokes.get(contents) ?? 1) - 1);
  }
});

function dialogParentFor(event: DesktopIpcEvent) {
  const tab = tabOf(event);
  if (tab) {
    const w = windowsById.get(tab.windowId);
    if (w && !w.win.isDestroyed()) return w.win;
  }
  return BrowserWindow.fromWebContents(event.sender) || undefined;
}

async function askFileCopyChoice(tab: DesktopMainTab, problem: FileCopyProblem,
  verb: string): Promise<Extract<SharedFileResult, { kind: "file-copy-choice" }>["choice"]> {
  const answer = consumeTestDialogAnswer();
  if (answer === "retry" || answer === "new" || answer === "continue" || answer === "cancel") return answer;
  const reasons = {
    changed: "The file copy changed outside Splitpage.",
    unavailable: "Could not update the file copy.",
    "maybe-original": "The file you chose may be one that a shared script already keeps. Save the new copy under a different name.",
    missing: "Some pictures are missing from this device."
  };
  const options: Electron.MessageBoxOptions = {
    type: "warning", title: "Splitpage", message: reasons[problem],
    detail: "Bring the file copy up to date before you " + verb + ", or go on without updating the file.",
    buttons: ["Try again", "Save as a new copy…", "Go on without updating the file", "Cancel"],
    defaultId: 0, cancelId: 3, noLink: true
  };
  const parent = windowsById.get(tab.windowId)?.win;
  const { response } = await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));
  return (["retry", "new", "continue", "cancel"] as const)[response] ?? "cancel";
}

function launchIntentFor(tab: DesktopMainTab) {
  if (tab.source.kind === "shared" && retainedSharedScript(tab.source)) return { type: "open-shared" };
  if (draftsHasDraft(tab.id)) return { type: "restore-draft" };
  if (COLLAB_UI && tab.shared) return { type: "blank" as const };
  if (tab.source.kind === "file" && tab.pendingPayload) return { type: "open-file" };
  return { type: "blank" };
}

function retainedSharedScript(identity: SharedScriptIdentity) {
  if (!COLLAB_UI) return undefined;
  const key = sharedScriptKey(identity);
  return desktopState.read().sharedScripts?.find(entry => sharedScriptKey(entry) === key);
}

function finishLaunchRestore(): void {
  unreachableTabs.afterCheck(() => {
    launchRestored = true;
    for (const absPath of queuedOpenPaths.splice(0)) routeLaunchFile(absPath, windowForOpening(lastFocusedWindowId));
    noticeRefusedFiles(queuedRefusedFiles.splice(0));
    for (const handoff of queuedHandoffs.splice(0)) routeDesktopHandoff(handoff);
    windowReveal.hurry(false);
  });
}

function routeHandedPath(absPath: string): void {
  callOffQuit();
  if (!launchRestored) {
    queuedOpenPaths.push(absPath);
    return;
  }
  routeOpenPath(absPath, { fromWindowId: lastFocusedWindowId });
}

const noticeRefusedFiles = createRefusedFilesNotice({
  dialog, testMode: TEST_MODE, restored: () => launchRestored, queued: queuedRefusedFiles,
  parentWindow: () => windowRecordFor(lastFocusedWindowId)?.win
});

function routeDesktopHandoff(handoff: SharedScriptIdentity | SharedBeatTarget): void {
  if (!launchRestored) {
    queuedHandoffs.push(handoff);
    if (TEST_STARTUP_GATE) console.log("[splitpage-test] queued handoff before restore");
    return;
  }
  const { deployment, script } = handoff;
  const identity = { deployment, script };
  const beat = "beat" in handoff ? { deployment, script, beat: handoff.beat } : null;
  const noteBeat = (tab: DesktopMainTab | null | undefined) => {
    if (!tab || !beat) return;
    pendingBeats.set(tab, beat);
    deliverPendingJoin(tab);
  };
  const entry = retainedSharedScript(identity);
  const open = entry ? sharedTab(sharedScriptKey(entry)) : undefined;
  if (entry && focusSharedTab(sharedScriptKey(entry))) {
    noteBeat(open);
    return;
  }
  const w = windowForOpening(lastFocusedWindowId) ?? createTabWindow({});
  if (entry) {
    noteBeat(createTab(w.id, { source: { kind: "shared", deployment, script }, launchIntent: { type: "open-shared" } }));
  } else {
    const active = tabs.get(w.activeTabId);
    const tab = active?.source.kind === "blank" && !active.closeKeepingDraft && !active.shared && active.pristine && !active.crashedNotReloaded && !pendingJoins.has(active)
      ? active : createTab(w.id);
    if (tab) {
      pendingJoins.set(tab, identity);
      if (beat) pendingBeats.set(tab, beat);
      deliverPendingJoin(tab);
    }
  }
  focusWindow(w.id);
}

function deliverPendingJoin(tab: DesktopMainTab): void {
  const identity = pendingJoins.get(tab);
  const target = pendingBeats.get(tab);
  if ((!identity && !target) || !tab.ready || !tab.view || tab.view.webContents.isDestroyed()) return;
  pendingJoins.delete(tab);
  pendingBeats.delete(tab);
  if (target) {
    const beat: DesktopIpcReceiveArgs<"splitpage:beat-handoff"> = [target.deployment, target.script, target.beat];
    tab.view.webContents.send("splitpage:beat-handoff", ...beat);
  }
  if (identity) {
    const ids: DesktopIpcReceiveArgs<"splitpage:join-handoff"> = [identity.deployment, identity.script];
    void suspension.exclude(tab.view.webContents);
    tab.view.webContents.send("splitpage:join-handoff", ...ids);
  }
}

function sharedReferenceFor(tab: DesktopMainTab) {
  if (tab.source.kind !== "shared") return tab.shared ?? null;
  const entry = retainedSharedScript(tab.source);
  if (!entry) return null;
  const { deployment, script, relayUrl } = entry;
  const address = new URL(relayUrl);
  address.protocol = address.protocol === "wss:" ? "https:" : "http:";
  return { deployment, script, address: address.origin };
}

function detachSharedTab(tab: DesktopMainTab): Promise<boolean> {
  const absPath = tab.fileId ? fileIds.pathOf(tab.fileId) : null;
  if (absPath) recents.note(absPath, tab.title);
  return leaveShared(tab, absPath ? { kind: "file", absPath } : { kind: "blank" }, persistShellState);
}

function focusSharedTab(name: string, except?: DesktopMainTab, leaseOwner?: number): boolean {
  const tab = sharedTab(name) ?? (leaseOwner === undefined ? undefined : tabs.get(webContentsIdToTabId.get(leaseOwner)));
  if (!tab || tab === except) return false;
  tabCommands.cancelClose(tab);
  return true;
}

const { registerFileIpc } = createFileIpc({
  dialog, documentsPath: () => app.getPath("documents"), fileIds, fileKeys, tabOnFile, recents, tabOf, dialogParentFor,
  consumeTestDialogAnswer, testDialogsSeen: () => testDialogsSeen, bundleJobs, savePicks, testMode: TEST_MODE,
  ...(fileCopies && { reservedCopyPath: fileCopies.reserved, mayBeCopyPath: fileCopies.mayBeOriginal })
});

const { registerShellIpc, openFound } = createShellIpc({
  tabOf, launchIntentFor, draftStore: () => draftStore, draftsIsHeld, hadPriorSession,
  shell, nativeTheme, themeChoice, videoFileGrants, ATTACHABLE_FILE: videoEmbed.ATTACHABLE_FILE,
  openableVideoPath: videoEmbed.openableVideoPath, bundleJobs,
  testVideoOpens, testPathReveals, testMode: TEST_MODE,
  async pickLocalAsset(event) {
    if (TEST_MODE) {
      const answer = consumeTestDialogAnswer();
      return typeof answer === "string" ? answer : null;
    }
    const result = await dialog.showOpenDialog(dialogParentFor(event), { title: "Choose asset file", properties: ["openFile"] });
    return result.canceled ? null : result.filePaths[0] ?? null;
  },
  videoThumbnail, updateStatus: () => updateStatus, skipUpdateCheck: SKIP_UPDATE_CHECK, setUpdateStatus,
  checkForUpdate, downloadUpdate, runUpdateInstaller, openPrompterInBrowser,
  voiceHelperInstance: voice.voiceHelperInstance
});

const { createNativeReplicaIpc }: { createNativeReplicaIpc: typeof CreateNativeReplicaIpc } = require("./native-replica-ipc.ts");
let handleReplica: ReturnType<typeof createNativeReplicaIpc> | undefined;
const sharedMediaForDevice = COLLAB_UI ? (() => {
  const { createSharedMedia }: { createSharedMedia: typeof CreateSharedMedia } = require("./shared-media.ts");
  const videoPaths: typeof VideoPaths = require(path.join(SHARED_ROOT, "video-path.ts"));
  const media = createSharedMedia(videoPaths);
  return async (event: DesktopIpcEvent, key: string, op: DesktopIpcArgs<"splitpage:shared-media">[1], raw: unknown): Promise<SharedMediaResult> => {
    const attached = () => {
      const tab = tabOf(event);
      return !!tab?.sharedAttached && tab.source.kind === "shared" && sharedScriptKey(tab.source) === key;
    };
    if (!media.validate(op, raw) || !attached()) return { outcome: "failed" };
    try {
      return await handleReplica?.media(event.sender, key, op === "locate" || op === "folder", attached,
        access => media.run(access, {
          async pick(folder, defaultPath) {
            const answer = TEST_MODE ? consumeTestDialogAnswer() : undefined;
            if (answer !== undefined) return typeof answer === "string" ? answer : undefined;
            const options: Electron.OpenDialogOptions = {
              title: folder ? "Choose project media folder" : "Locate file", ...(defaultPath && { defaultPath }),
              properties: [folder ? "openDirectory" : "openFile"]
            };
            const result = await dialog.showOpenDialog(dialogParentFor(event), options);
            return result.canceled ? undefined : result.filePaths[0];
          },
          async confirm(message, detail) {
            const answer = TEST_MODE ? consumeTestDialogAnswer() : undefined;
            if (answer !== undefined) return answer === "link-media";
            const options: Electron.MessageBoxOptions = {
              type: "warning", title: "Splitpage", message, detail, buttons: ["Link", "Cancel"],
              defaultId: 1, cancelId: 1, noLink: true
            };
            const parent = dialogParentFor(event);
            const result = await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));
            return result.response === 0;
          },
          open: file => openFound({ ok: true, path: file })
        }, op, raw)) ?? { outcome: "failed" };
    } catch { return { outcome: "failed" }; }
  };
})() : undefined;

function nativeReplicaForDevice(sender: Electron.WebContents, request: unknown,
  manage?: Parameters<ReturnType<typeof createNativeReplicaIpc>>[2]): Promise<NativeReplicaReply> {
  if (!Array.isArray(request) || typeof request[1] !== "string" || !request[1].includes("/")) {
    throw new TypeError("Native replica requests require deployment and script identities.");
  }
  const tab = tabs.get(webContentsIdToTabId.get(sender.id));
  const [operation, key, bytes, missing, mode, copyDocId, readFrom]: unknown[] = request;
  if (fileCopies && typeof key === "string" && tab?.source.kind === "shared" && sharedScriptKey(tab.source) === key) {
    if ((operation === "file-copy-status" || operation === "file-copy-read") && request.length === 2) return fileCopies[operation === "file-copy-read" ? "read" : "status"](key);
    if (tab.sharedAttached && operation === "file-copy-stop" && request.length === 2) return fileCopies.forget(key).then<NativeReplicaReply>(ok => ok
      ? { kind: "file-copy", file: null } : { kind: "file-copy-problem", problem: "unavailable" });
    if (operation === "file-copy-choice" && request.length === 4 &&
        (bytes === "changed" || bytes === "unavailable" || bytes === "missing" || bytes === "maybe-original") && (missing === "leave" || missing === "stop")) {
      const reason = missing === "leave" ? "leave the shared script" : "stop sharing";
      return askFileCopyChoice(tab, bytes, reason).then<NativeReplicaReply>(choice => ({ kind: "file-copy-choice", choice }));
    }
    if (tab.sharedAttached && operation === "file-copy-write" && (request.length === 6 || request.length === 7 && (readFrom === null || typeof readFrom === "string")) && bytes instanceof Uint8Array && bytes.byteLength > 0 &&
        bytes.buffer instanceof ArrayBuffer && typeof missing === "number" && Number.isSafeInteger(missing) && missing >= 0 &&
        typeof copyDocId === "string" && DOC_ID_RE.test(copyDocId) &&
        (mode === "check" || mode === "overwrite" || mode === "new" || mode === "export")) {
      return fileCopies.write(key, bytes, missing, mode, copyDocId, async () => {
        const answer = consumeTestDialogAnswer();
        if (answer !== undefined) return typeof answer === "string" && /\.splitpage$/i.test(answer) ? answer : null;
        const source = fileCopies.lookup(key);
        const defaultPath = source ? path.join(path.dirname(source.absPath), path.parse(source.absPath).name + " copy.splitpage") : undefined;
        const result = await dialog.showSaveDialog(windowsById.get(tab.windowId)?.win, {
          defaultPath, filters: [{ name: "Splitpage", extensions: ["splitpage"] }],
          properties: ["showOverwriteConfirmation"]
        });
        return !result.canceled && result.filePath && /\.splitpage$/i.test(result.filePath) ? result.filePath : null;
      }, readFrom as string | null | undefined);
    }
  }
  handleReplica ??= createNativeReplicaIpc(app.getPath("userData"), readNativeMembership, undefined, {
    encrypt(token) {
      if (!safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === "basic_text") {
        throw new Error("The operating system key store is unavailable.");
      }
      return safeStorage.encryptString(token);
    },
    decrypt: bytes => safeStorage.decryptString(bytes)
  });
  return handleReplica(sender, request, manage, COLLAB_UI && tab ? {
    focus: (name, leaseOwner) => focusSharedTab(name, tab, leaseOwner),
    async note(name, raw) {
      const entry = readSharedScriptCatalogueEntry(raw);
      if (!entry || sharedScriptKey(entry) !== name || focusSharedTab(name, tab)) return false;
      const { deployment, script } = entry;
      const source = shareSources.get(sender);
      const record = source?.complete && sharedScriptKey(source.record) === name ? source.record : undefined;
      unindexTabSource(tab);
      tab.source = { kind: "shared", deployment, script };
      delete tab.shared;
      tab.sharedAttached = true;
      tab.fileId = null;
      indexTabSource(tab);
      contentShown(tab);
      const wrote = await desktopState.write(current => ({
        ...current,
        ...(!sessionWritesAreFrozen() && shellStateAsV2()),
        sharedScripts: [entry, ...(current.sharedScripts ?? []).filter(item => sharedScriptKey(item) !== name)],
        ...(record && { sharedFileCopies: [record, ...(current.sharedFileCopies ?? []).filter(item => sharedScriptKey(item) !== name)] })
      }));
      if (wrote && record) shareSources.delete(sender);
      return wrote;
    },
    async forgot(name) {
      if (fileCopies && !await fileCopies.releaseOrphan(name)) throw new Error("Could not remove the file copy record.");
      const written = await desktopState.write(current => {
        if (!current.sharedScripts?.some(entry => sharedScriptKey(entry) === name)) return current;
        current.sharedScripts = current.sharedScripts.filter(entry => sharedScriptKey(entry) !== name);
        return current;
      });
      if (!written) throw new Error("Could not remove the shared script from Recent.");
    },
    detached: name => departureStored(tab, name, () => detachSharedTab(tab), persistShellState)
  } : undefined);
}

const { registerTabStripIpc, routeSharedRecent } = createTabStripIpc({
  tabStripWindowOf, shellStateForWindow, tabs, createTab, activateTab, requestCloseTab, reorderTab,
  moveTabToWindow, tearOffToNewWindow, recents, focusShared: entry => focusSharedTab(sharedScriptKey(entry)),
  showTabMenu: tabCommands.showTabMenu
});

const { registerDocumentIpc } = createDocumentIpc({
  documentStateChanged: scheduleTabSuspension, contentShown, detachSharedTab,
  tabOf, tabs, pathToTabId, tabOnFile, fileKeys, fileIds, unindexTabSource, indexTabSource, recents, windowsById, applyWindowTitle,
  pushShellState, persistShellState, docClaims, testMode: TEST_MODE, flushPendingPayload, deliverPendingJoin, deliverMenuCommand, restoreNotice,
  routeOpenPath, isFileCopy: absPath => !!fileCopies?.recorded(absPath), noticeRefusedFiles,
  draftStore: () => draftStore, draftFiniteNumber, draftBodyTooLarge, buildDraftHeader,
  pendingDraftFlushes, nativeReplicaForDevice, routeSharedRecent,
  ...(sharedMediaForDevice && { sharedMediaForDevice }),
  ...(fileCopies && { canAttachFile(tab: DesktopMainTab, absPath: string) {
    if (!fileCopies.reserved(absPath)) return true;
    const copy = fileCopies.forPath(absPath);
    return !!copy && tab.source.kind === "shared" && sharedScriptKey(copy) === sharedScriptKey(tab.source);
  } })
});

const { registerHistoryBlobIpc } = createHistoryBlobIpc({
  historyStore: () => historyStore, historyHolds, historyProtectList, historyWireMeta,
  blobStore: () => blobStore, historyPolicy, sniffImageMime, DOC_ID_RE
});

const { registerTestModeIpc } = createTestModeIpc({
  testMode: TEST_MODE, app, BrowserWindow, Menu, contextMenus, tabOf, tabs, windowsById, requestCloseTab,
  draftStore: () => draftStore, draftsPreviousSession: () => draftsPreviousSession,
  createTab, activateTab, createTabWindow, moveTabToWindow, liveWindows,
  testExternalOpens, testVideoOpens, testPathReveals, windowReveals: windowReveal.shown, prompterShare: voice.prompterShare,
  voiceHelperInstance: voice.voiceHelperInstance
});

const { registerPrintIpc } = createPrintIpc({ pdfPrinter: createPdfPrinter({ app, session, WebContentsView }) });

function showWaitingWindows() {
  if (!launchRestored) windowReveal.hurry();
  windowReveal.all("asked");
}

onSecondInstance((_event, argv, cwd) => {
  showWaitingWindows();
  const args = app.isPackaged ? argv.slice(1) : argv.slice(2);
  const { files, refused } = launchFilesFrom(args, cwd);
  for (const f of files) routeHandedPath(f);
  noticeRefusedFiles(refused);
  const handoff = COLLAB_UI && readDesktopHandoff(args, handoffScheme);
  if (handoff) callOffQuit();
  if (handoff) routeDesktopHandoff(handoff);
  else focusWindow(lastFocusedWindowId);
});

app.on("open-url", (event, url) => {
  event.preventDefault();
  const handoff = COLLAB_UI && readDesktopHandoff([url], handoffScheme);
  if (!handoff) return;
  callOffQuit();
  routeDesktopHandoff(handoff);
});

app.on("open-file", (event, filePath) => {
  event.preventDefault();
  if (isDesktopHandoffArgument(filePath)) return;
  if (!app.isReady()) {
    argvFilesToOpen.push(filePath);
    return;
  }
  showWaitingWindows();
  routeHandedPath(filePath);
  focusWindow(lastFocusedWindowId);
});

app.setAppUserModelId("com.retrogorilla.splitpage");

async function waitForTestStartupGate(gate: string): Promise<void> {
  console.log("[splitpage-test] waiting before restore");
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && !fs.existsSync(gate)) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

app.whenReady().then(async () => {
  if (COLLAB_UI && !TEST_MODE) {
    void registerHandoffScheme({
      platform: process.platform, app, scheme: handoffScheme, productName: app.getName(),
      execPath: process.execPath, appDir: __dirname, env: process.env, home: app.getPath("home"),
      writeFile: (file, text) => writeHandoffEntry(fsp, file, text, String(process.pid)),
      runXdgMime(args) { execFile("xdg-mime", args, () => {}); }
    });
  }
  nativeTheme.themeSource = themeChoice.read();
  desktopState.sweepTempFiles();
  recents.load();
  const draftInit = initDraftStore();
  initBlobStore();
  initHistoryStore();
  if (relaySetup) await relaySetup.recoverShares().catch(() => {});
  if (TEST_STARTUP_GATE) await waitForTestStartupGate(TEST_STARTUP_GATE);
  registerProtocol();
  registerIpc({
    registerFileIpc, registerShellIpc, registerDocumentIpc,
    registerHistoryBlobIpc, registerTabStripIpc, registerTestModeIpc, registerPrintIpc
  });
  buildMenu();

  nativeTheme.on("updated", () => {
    const overlay = titleBarOverlayColors();
    for (const w of windowsById.values()) {
      if (w.win.isDestroyed()) continue;
      w.win.setBackgroundColor(backgroundColorForTheme());
      try { w.win.setTitleBarOverlay(overlay); } catch { }
    }
    for (const w of liveWindows()) {
      for (const view of w.win.contentView.children) view.setBackgroundColor(backgroundColorForTheme());
    }
  });

  session.defaultSession.on("will-download", (_event, item) => {
    item.setSaveDialogOptions({ defaultPath: item.getFilename() });
  });

  const APP_PAGE_RE = /^splitpage:\/\/app(\/|$)/;
  const APP_PERMISSIONS = ["media", "clipboard-sanitized-write", "clipboard-read", "fullscreen"];
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const url = webContents.getURL();
    const asking = details && typeof details.requestingUrl === "string" ? details.requestingUrl
      : (details && details.isMainFrame === false ? "" : url);
    const fullScreenTab = permission === "fullscreen" ? tabs.get(webContentsIdToTabId.get(webContents.id)) : undefined;
    if (fullScreenTab) pageFullScreen.asked(fullScreenTab);
    callback(APP_PAGE_RE.test(url) && APP_PAGE_RE.test(asking) && APP_PERMISSIONS.includes(permission));
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    const url = webContents ? webContents.getURL() : "";
    const asking = (details && details.requestingUrl) || requestingOrigin || "";
    return APP_PAGE_RE.test(url) && APP_PAGE_RE.test(asking) && APP_PERMISSIONS.includes(permission);
  });
  installPlayerReferer(session.defaultSession);

  if (!SKIP_UPDATE_CHECK) checkForUpdate();

  // why: a file opened from here on is compared with each file copy's real name, which only the disk knows
  await fileCopies?.readIdentities();
  restoreSessionAtLaunch(draftInit);
  finishLaunchRestore();

  // why: first, so the window that listener opens when there is none still waits for its page
  app.on("activate", () => windowReveal.all("asked"));
  registerActivate();
});

app.on("before-quit", saveFinalPlaces);
registerQuitHandlers();

}
