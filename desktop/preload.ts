"use strict";

import type { DesktopPort, DesktopFileEntry } from "../src/adapters/desktop/desktop-port.ts";
import type { DesktopChannel } from "./ipc-channels.ts";
import type { DesktopChannelRow, DesktopIpcArgs, DesktopIpcContract, DesktopIpcReceiveArgs, DesktopIpcResult } from "../shared/desktop-contract.d.ts";

type PreloadChannelName<D extends DesktopChannelRow["direction"]> = Extract<DesktopChannel, { direction: D }>["name"];
declare const SPLITPAGE_COLLAB_UI: boolean;

interface PreloadElectronBoundary {
  contextBridge: { exposeInMainWorld: (name: string, value: DesktopPort & Partial<PreloadTestHooks>) => void };
  ipcRenderer: {
    invoke: <C extends PreloadChannelName<"invoke">>(name: C, ...args: DesktopIpcArgs<C>) => Promise<DesktopIpcResult<C>>;
    send: <C extends PreloadChannelName<"send">>(name: C, ...args: DesktopIpcArgs<C>) => void;
    sendSync: <C extends PreloadChannelName<"sendSync">>(name: C, ...args: DesktopIpcArgs<C>) => DesktopIpcResult<C>;
    on: <C extends PreloadChannelName<"receive">>(name: C, handler: (event: unknown, ...args: DesktopIpcReceiveArgs<C>) => void) => void;
  };
  webUtils: { getPathForFile: (file: unknown) => string };
}

interface PreloadTestHooks {
  __testRequestClose: () => void;
  __testRequestQuit: () => void;
  __testRequestCloseTab: () => void;
  __testShell: (...args: DesktopIpcArgs<"splitpage:test-shell">) => Promise<DesktopIpcResult<"splitpage:test-shell">>;
  __testDupLoser: (...args: DesktopIpcArgs<"splitpage:test-dup-loser">) => Promise<DesktopIpcResult<"splitpage:test-dup-loser">>;
  __testDraftStatus: (...args: DesktopIpcArgs<"splitpage:test-draft-status">) => Promise<DesktopIpcResult<"splitpage:test-draft-status">>;
  __testCrashRenderer: () => void;
}


const { contextBridge, ipcRenderer, webUtils }: PreloadElectronBoundary = require("electron");

function reviveFileEntry(entry: DesktopFileEntry): DesktopFileEntry;
function reviveFileEntry(entry: DesktopFileEntry | null): DesktopFileEntry | null;
function reviveFileEntry(entry: DesktopFileEntry | null): DesktopFileEntry | null {
  if (entry && entry.bytes && !(entry.bytes instanceof Uint8Array)) {
    entry = { ...entry, bytes: new Uint8Array(entry.bytes) };
  }
  return entry;
}

if (location.origin === "splitpage://app") {
  const channelDirections = new Map<keyof DesktopIpcContract, Set<DesktopChannelRow["direction"]>>();
  for (const entry of ipcRenderer.sendSync("splitpage:ipc-table-sync") || []) {
    if (!channelDirections.has(entry.name)) channelDirections.set(entry.name, new Set());
    (channelDirections.get(entry.name) as Set<DesktopChannelRow["direction"]>).add(entry.direction);
  }

  const channel = <C extends keyof DesktopIpcContract>(name: C, direction: DesktopChannelRow["direction"]): C => {
    const directions = channelDirections.get(name);
    if (!directions || !directions.has(direction)) {
      throw new Error("splitpage: " + name + " (" + direction + ") is not a channel this origin may use");
    }
    return name;
  };

  const invoke = <C extends PreloadChannelName<"invoke">>(name: C, ...args: DesktopIpcArgs<C>) => ipcRenderer.invoke(channel(name, "invoke"), ...args);
  const send = <C extends PreloadChannelName<"send">>(name: C, ...args: DesktopIpcArgs<C>) => ipcRenderer.send(channel(name, "send"), ...args);
  const sendSync = <C extends PreloadChannelName<"sendSync">>(name: C, ...args: DesktopIpcArgs<C>) => ipcRenderer.sendSync(channel(name, "sendSync"), ...args);
  const receive = <C extends PreloadChannelName<"receive">>(name: C, handler: (event: unknown, ...args: DesktopIpcReceiveArgs<C>) => void) => ipcRenderer.on(channel(name, "receive"), handler);

  let openFileStartedCallback: Parameters<DesktopPort["onOpenFileStarted"]>[0] | null = null;
  let openFileCallback: Parameters<DesktopPort["onOpenFile"]>[0] | null = null;
  let openFileFailedCallback: Parameters<DesktopPort["onOpenFileFailed"]>[0] | null = null;
  let menuCommandCallback: Parameters<DesktopPort["onMenuCommand"]>[0] | null = null;
  let restoreNoticeCallback: Parameters<DesktopPort["onRestoreNotice"]>[0] | null = null;
  let reassignDocIdCallback: Parameters<DesktopPort["onReassignDocId"]>[0] | null = null;
  let draftFlushCallback: Parameters<DesktopPort["onDraftFlush"]>[0] | null = null;
  let updateStatusCallback: Parameters<DesktopPort["onUpdateStatus"]>[0] | null = null;
  let voiceEventCallback: Parameters<DesktopPort["onVoiceEvent"]>[0] | null = null;

  receive("splitpage:open-file-started", (_event, requestId) => {
    if (openFileStartedCallback) openFileStartedCallback(requestId);
  });
  receive("splitpage:open-file", (_event, entry, requestId) => {
    if (openFileCallback) openFileCallback(reviveFileEntry(entry), requestId);
  });
  receive("splitpage:open-file-failed", (_event, failure) => {
    if (openFileFailedCallback) openFileFailedCallback(failure);
  });
  receive("splitpage:menu-command", (_event, command) => {
    if (menuCommandCallback) menuCommandCallback(command);
  });
  receive("splitpage:restore-notice", (_event, payload) => {
    if (restoreNoticeCallback) restoreNoticeCallback(payload);
  });
  receive("splitpage:update-status", (_event, status) => {
    if (updateStatusCallback) updateStatusCallback(status);
  });
  receive("splitpage:voice-event", (_event, payload) => {
    if (voiceEventCallback) voiceEventCallback(payload);
  });
  const bundleProgress = new Map<string, Parameters<DesktopPort["bundleVideoFile"]>[2]>();
  receive("splitpage:bundle-progress", (_event, payload) => {
    const cb = payload && bundleProgress.get(payload.job);
    if (cb) cb({ done: payload.done, total: payload.total });
  });
  const bundleJob = <T>(job: string, onProgress: Parameters<DesktopPort["bundleVideoFile"]>[2], run: () => Promise<T>): Promise<T> => {
    if (typeof onProgress === "function") bundleProgress.set(job, onProgress);
    return run().finally(() => { bundleProgress.delete(job); });
  };
  let bundleCarryCallback: Parameters<DesktopPort["onBundleCarry"]>[0] | null = null;
  receive("splitpage:bundle-carry", (_event, payload) => {
    if (bundleCarryCallback && payload) bundleCarryCallback(payload);
  });
  receive("splitpage:reassign-doc-id", (_event, payload) => {
    if (reassignDocIdCallback) reassignDocIdCallback(payload);
  });
  receive("splitpage:draft-flush", (_event, ...args) => {
    const [reqId, keep] = args;
    const reply = (result: DesktopIpcArgs<"splitpage:draft-flushed">[1]) => {
      try { send("splitpage:draft-flushed", reqId, result); } catch (_) { }
    };
    if (typeof draftFlushCallback !== "function") { reply({ ok: false, code: "NO_TAB" }); return; }
    Promise.resolve()
      .then(() => (draftFlushCallback as NonNullable<typeof draftFlushCallback>)({
        keep: keep === true, ...(SPLITPAGE_COLLAB_UI && args[2] && { fileCopyMode: args[2] })
      }))
      .then(
        (result) => reply(result && typeof result === "object" ? result : { ok: true }),
        () => reply({ ok: false })
      );
  });

  const appVersion = sendSync("splitpage:get-app-version-sync");

  const boot: Partial<NonNullable<DesktopIpcResult<"splitpage:tab-boot-sync">>> = sendSync("splitpage:tab-boot-sync") || {};
  const tabId = typeof boot.tabId === "string" ? boot.tabId : null;
  const windowId = typeof boot.windowId === "string" ? boot.windowId : null;
  const launchIntent = boot.launchIntent && typeof boot.launchIntent === "object"
    ? { type: String(boot.launchIntent.type || "blank") }
    : { type: "blank" };
  const hadPriorSession = boot.hadPriorSession === true;
  const firstTabOfLaunch = boot.firstTabOfLaunch === true;
  const hasDraftToRestore = boot.hasDraftToRestore === true;

  const testMode = sendSync("splitpage:is-test-mode-sync");

  const bridge: DesktopPort & Partial<PreloadTestHooks> = {
    isDesktop: true,
    platform: process.platform,
    appVersion,

    tabId,
    windowId,
    launchIntent,
    hadPriorSession,
    firstTabOfLaunch,
    hasDraftToRestore,

    openFileDialog() {
      return invoke("splitpage:open-file-dialog").then(reviveFileEntry);
    },

    openDroppedScript(file) {
      let filePath;
      try { filePath = webUtils.getPathForFile(file) || ""; } catch { filePath = ""; }
      if (!filePath) return Promise.resolve(null);
      return invoke("splitpage:dropped-script", filePath).catch(() => null);
    },

    saveFileDialog(options) {
      return invoke("splitpage:save-file-dialog", options || {});
    },

    readFile(id) {
      return invoke("splitpage:read-file", id).then<DesktopFileEntry>(reviveFileEntry);
    },

    writeFile(id, data) {
      return invoke("splitpage:write-file", id, data);
    },

    statFile(id) {
      return invoke("splitpage:stat-file", id);
    },

    sameFile(a, b) {
      return invoke("splitpage:same-file", a, b);
    },

    holdSaveFile(id) {
      send("splitpage:hold-save-file", id);
    },

    releaseSavePick(id) {
      send("splitpage:release-save-pick", id);
    },

    routeOpen(payload) {
      return invoke("splitpage:route-open", payload);
    },

    listRecents() {
      return invoke("splitpage:recents-list");
    },

    removeRecent(fileId) {
      return invoke("splitpage:recents-remove", fileId);
    },

    clearRecents() {
      return invoke("splitpage:recents-clear");
    },

    onRestoreNotice(cb) {
      restoreNoticeCallback = cb;
    },

    onReassignDocId(cb) {
      reassignDocIdCallback = cb;
    },

    onOpenFileStarted(cb) {
      openFileStartedCallback = cb;
    },

    onOpenFile(cb) {
      openFileCallback = cb;
      send("splitpage:renderer-ready");
    },

    onOpenFileFailed(cb) {
      openFileFailedCallback = cb;
    },

    onMenuCommand(cb) {
      menuCommandCallback = cb;
    },

    setDocumentState(state) {
      send("splitpage:set-document-state", state);
    },

    writeDraft(payload) {
      return invoke("splitpage:draft-write", payload);
    },

    discardDraft(seq) {
      return invoke("splitpage:draft-discard", { seq });
    },

    takeDraft() {
      return invoke("splitpage:draft-take").then((taken) => {
        if (taken && taken.file) taken.file = reviveFileEntry(taken.file);
        return taken;
      });
    },

    draftRestoreDone(outcome) {
      send("splitpage:draft-restore-done", { outcome });
    },

    onDraftFlush(cb) {
      draftFlushCallback = cb;
    },

    historyPut(docId, meta, stateJson, opts) {
      const o = opts && typeof opts === "object" ? opts : {};
      const wire: DesktopIpcArgs<"splitpage:history-put">[3] = { protect: Array.isArray(o.protect) ? o.protect : [] };
      if (o.older === true) wire.older = true;
      if (o.imported === true) wire.imported = true;
      if (o.spare === true) wire.spare = true;
      return invoke("splitpage:history-put", docId, meta, stateJson, wire);
    },

    historyList(docId) {
      return invoke("splitpage:history-list", docId == null ? null : docId);
    },

    historyGet(query, snapshotId) {
      return invoke("splitpage:history-get", query, snapshotId);
    },

    historyCopy(fromDocId, toDocId) {
      return invoke("splitpage:history-copy", fromDocId, toDocId);
    },

    historyTouch(docId, title) {
      return invoke("splitpage:history-touch", docId, title);
    },

    historyListDocs() {
      return invoke("splitpage:history-list-docs");
    },

    blobPut(sha, bytes) {
      return invoke("splitpage:blob-put", sha, bytes);
    },

    blobGet(sha) {
      return invoke("splitpage:blob-get", sha).then((got) => {
        if (got && got.bytes && !(got.bytes instanceof Uint8Array)) got = { ...got, bytes: new Uint8Array(got.bytes) };
        return got || null;
      });
    },

    blobMissing(shas) {
      return invoke("splitpage:blob-missing", shas);
    },

    printToPdf(html) {
      return invoke("splitpage:print-to-pdf", html).then((printed) => ({
        bytes: new Uint8Array(printed?.bytes ?? 0), unavailablePictures: printed?.unavailablePictures ?? 0
      }));
    },

    nativeReplica: (...args: DesktopIpcArgs<"splitpage:native-replica">) => invoke("splitpage:native-replica", ...args),
    ...(SPLITPAGE_COLLAB_UI && channelDirections.has("splitpage:shared-media") && {
      sharedMedia: (...args: DesktopIpcArgs<"splitpage:shared-media">) => invoke("splitpage:shared-media", ...args)
    }),

    getSessionInfo() {
      return invoke("splitpage:get-session-info");
    },

    openExternal(url) {
      send("splitpage:open-external", url);
    },

    setTheme(mode) {
      send("splitpage:set-theme", String(mode));
    },

    grantVideoFile(file) {
      let filePath;
      try { filePath = webUtils.getPathForFile(file) || ""; } catch { filePath = ""; }
      if (!filePath) return Promise.resolve(null);
      return invoke("splitpage:video-file-grant", filePath).then((t) => (typeof t === "string" ? t : null), () => null);
    },

    openVideoFile(token) {
      return invoke("splitpage:video-file-open", String(token || ""));
    },

    videoFilePath(file) {
      try { return webUtils.getPathForFile(file) || null; } catch { return null; }
    },

    openVideoPath(storedPath, size) {
      if (Number.isSafeInteger(size)) return invoke("splitpage:video-path-open", String(storedPath || ""), size);
      return invoke("splitpage:video-path-open", String(storedPath || ""));
    },
    revealPath(storedPath) {
      if (typeof storedPath !== "string") return Promise.resolve({ ok: false, code: "REFUSED" });
      return invoke("splitpage:reveal-path", storedPath);
    },
    pickAssetPath: () => invoke("splitpage:pick-asset-path"),

    bundleVideoFile(token, job, onProgress) {
      const id = String(job || "");
      return bundleJob(id, onProgress, () => invoke("splitpage:bundle-file", String(token || ""), id));
    },

    moveVideoFile(token, job, onProgress) {
      const id = String(job || "");
      return bundleJob(id, onProgress, () => invoke("splitpage:bundle-move", String(token || ""), id));
    },

    planCreateBundle(paths) {
      return invoke("splitpage:bundle-create-plan", paths);
    },

    bundlePath(path, job, choice, onProgress) {
      const id = String(job || "");
      return bundleJob(id, onProgress, () => invoke("splitpage:bundle-path", path, id, choice));
    },

    onBundleCarry(cb) {
      bundleCarryCallback = typeof cb === "function" ? cb : null;
    },

    cancelBundle(job) {
      send("splitpage:bundle-cancel", String(job || ""));
    },

    openBundledFile(name) {
      return invoke("splitpage:bundled-file-open", String(name || ""));
    },

    planBundleSave(fileId, names) {
      return invoke("splitpage:bundle-save-plan", String(fileId || ""), Array.isArray(names) ? names.map((n) => String(n)) : []);
    },

    chooseBundleSave(fileId, choice) {
      return invoke("splitpage:bundle-save-choice", String(fileId || ""), String(choice || ""));
    },

    planBundleExport(job, scriptName, data, scriptId) {
      return invoke("splitpage:bundle-export-plan", String(job || ""), String(scriptName || ""), data, String(scriptId || ""));
    },

    exportBundle(job, fileId, onProgress) {
      const id = String(job || "");
      return bundleJob(id, onProgress, () => invoke("splitpage:bundle-export", id, String(fileId || "")));
    },

    videoThumbnail(host, ref) {
      return invoke("splitpage:video-thumbnail", host, ref).then((got): Awaited<ReturnType<DesktopPort["videoThumbnail"]>> => {
        if (got && got.ok && got.bytes && !(got.bytes instanceof Uint8Array)) got = { ...got, bytes: new Uint8Array(got.bytes) };
        return got || { ok: false, code: "UNAVAILABLE" };
      }, (): Awaited<ReturnType<DesktopPort["videoThumbnail"]>> => ({ ok: false, code: "REFUSED" }));
    },

    getUpdateStatus() {
      return invoke("splitpage:update-status");
    },

    checkForUpdate() {
      return invoke("splitpage:update-check");
    },

    downloadUpdate() {
      return invoke("splitpage:update-download");
    },

    installUpdate() {
      return invoke("splitpage:update-install");
    },

    onUpdateStatus(cb) {
      updateStatusCallback = cb;
    },

    openPrompterInBrowser() {
      return invoke("splitpage:prompter-open-in-browser");
    },

    openPrompterInChromium() {
      return invoke("splitpage:prompter-open-in-chromium");
    },

    voiceStatus() {
      return invoke("splitpage:voice-status");
    },

    voiceStart(microphone) {
      return microphone === undefined ? invoke("splitpage:voice-start") : invoke("splitpage:voice-start", microphone);
    },

    voiceMicrophones() {
      return invoke("splitpage:voice-microphones");
    },

    voiceStop(session) {
      return session === undefined ? invoke("splitpage:voice-stop") : invoke("splitpage:voice-stop", session);
    },

    onVoiceEvent(cb) {
      voiceEventCallback = cb;
    }
  };

  if (testMode) {
    bridge.__testRequestClose = () => send("splitpage:test-request-close");
    bridge.__testRequestQuit = () => send("splitpage:test-request-quit");
    bridge.__testRequestCloseTab = () => send("splitpage:test-request-close-tab");
    bridge.__testShell = (op, args) => invoke("splitpage:test-shell", op, args);
    bridge.__testDupLoser = (a, b) => invoke("splitpage:test-dup-loser", a, b);
    bridge.__testDraftStatus = (tabId) => invoke("splitpage:test-draft-status", tabId);
    bridge.__testCrashRenderer = () => send("splitpage:test-crash-renderer");
  }

  if (SPLITPAGE_COLLAB_UI && channelDirections.has("splitpage:relay-owner-status")) {
    let joinHandoffListener: Parameters<NonNullable<DesktopPort["onJoinHandoff"]>>[0] = null;
    let pendingHandoff: DesktopIpcReceiveArgs<"splitpage:join-handoff"> | null = null;
    receive("splitpage:join-handoff", (_event, deployment, script) => {
      if (joinHandoffListener) joinHandoffListener(deployment, script);
      else pendingHandoff = [deployment, script];
    });
    let beatHandoffListener: Parameters<NonNullable<DesktopPort["onBeatHandoff"]>>[0] = null;
    let pendingBeat: DesktopIpcReceiveArgs<"splitpage:beat-handoff"> | null = null;
    receive("splitpage:beat-handoff", (_event, deployment, script, beat) => {
      if (beatHandoffListener) beatHandoffListener(deployment, script, beat);
      else pendingBeat = [deployment, script, beat];
    });
    Object.assign(bridge, {
      onJoinHandoff(cb: typeof joinHandoffListener) {
        joinHandoffListener = cb;
        if (!cb || !pendingHandoff) return;
        const ids = pendingHandoff;
        pendingHandoff = null;
        cb(...ids);
      },
      onBeatHandoff(cb: typeof beatHandoffListener) {
        beatHandoffListener = cb;
        if (!cb || !pendingBeat) return;
        const ids = pendingBeat;
        pendingBeat = null;
        cb(...ids);
      },
      relayOwner: {
        status: () => invoke("splitpage:relay-owner-status"),
        open: () => invoke("splitpage:relay-owner-open"),
        testConnection: () => invoke("splitpage:relay-owner-test"),
        clear: () => invoke("splitpage:relay-owner-clear")
      } satisfies NonNullable<DesktopPort["relayOwner"]>,
      relayAccount: (...args: DesktopIpcArgs<"splitpage:relay-account">) => invoke("splitpage:relay-account", ...args),
      sharedReference: (...args: DesktopIpcArgs<"splitpage:relay-owner-resume">) => invoke("splitpage:relay-owner-resume", ...args),
      manageSharing: (...args: DesktopIpcArgs<"splitpage:relay-owner-sharing">) => invoke("splitpage:relay-owner-sharing", ...args),
      shareScript: {
        create: (...args) => invoke("splitpage:relay-owner-share-create", ...args),
        abandon: id => invoke("splitpage:relay-owner-share-abandon", id),
        complete: id => invoke("splitpage:relay-owner-share-complete", id)
      } satisfies NonNullable<DesktopPort["shareScript"]>
    });
  }
  contextBridge.exposeInMainWorld("splitpageDesktop", bridge);

}
