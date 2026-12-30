"use strict";

import type { createDraftStore, restoreDoneAction as RestoreDoneAction } from "./drafts.ts";

import type { DesktopWireFailure } from "../shared/desktop-contract.d.ts";

import type * as NodeFs from "node:fs";
import type { DesktopNativePath } from "./native-inputs.d.ts";

import type { DesktopDocumentIpcDependencies, DesktopRegisterIpcGroup } from "./ipc-boundaries.d.ts";
import type { DesktopMainTab } from "./main-types.d.ts";
import type { DesktopFileService } from "./file-service.ts";
import type * as UnreachableTabs from "./unreachable-tabs.ts";
import type { LAST_KNOWN_TITLE_MAX as DesktopTitleLimit } from "./desktop-state.ts";

const { readFileEntry, pathKey }: DesktopFileService = require("./file-service.ts");
const fs: typeof NodeFs = require("node:fs");
const path: DesktopNativePath = require("node:path");
const { driveAnswersInTime }: { driveAnswersInTime: typeof UnreachableTabs.driveAnswersInTime } = require("./unreachable-tabs.ts");
const { restoreDoneAction }: { restoreDoneAction: typeof RestoreDoneAction } = require("./drafts.ts");
const { LAST_KNOWN_TITLE_MAX }: { LAST_KNOWN_TITLE_MAX: typeof DesktopTitleLimit } = require("./desktop-state.ts");

function createDocumentIpc({
  tabOf, tabs, pathToTabId, tabOnFile, fileKeys, fileIds, unindexTabSource, indexTabSource, recents, windowsById, applyWindowTitle,
  pushShellState, persistShellState, docClaims, testMode: TEST_MODE, flushPendingPayload, deliverPendingJoin, deliverMenuCommand, restoreNotice,
  routeOpenPath, isFileCopy, noticeRefusedFiles, draftStore, draftFiniteNumber, draftBodyTooLarge, buildDraftHeader,
  pendingDraftFlushes, nativeReplicaForDevice, sharedMediaForDevice, routeSharedRecent, canAttachFile, documentStateChanged, contentShown,
  detachSharedTab
}: DesktopDocumentIpcDependencies) {
  const draftTakes = new WeakMap<DesktopMainTab, { key: string | null }>();
  const draftFileReads = new Map<string, { tabId: string; settled: Promise<void> }>();

  function releaseDraftPath(tab: DesktopMainTab, key: string) {
    if (pathToTabId.get(key) !== tab.id) return;
    pathToTabId.delete(key);
    if (tab.source.kind !== "file" || pathKey(tab.source.absPath) !== key) return;
    tab.source = { kind: "blank" };
    tab.fileId = null;
    tab.pendingPayload = null;
    indexTabSource(tab);
    persistShellState();
  }

  function registerDocumentIpc({ ipcHandle, ipcOn }: Parameters<DesktopRegisterIpcGroup>[0]) {
    ipcHandle("splitpage:native-replica", (event, request) => nativeReplicaForDevice(event.sender, request));
    if (sharedMediaForDevice) ipcHandle("splitpage:shared-media", sharedMediaForDevice);
    ipcOn("splitpage:set-document-state", (event, docState) => {
      const tab = tabOf(event);
      if (!tab) return;
      const s = docState || {};
      const restoringDraft = tab.launchIntent?.type === "restore-draft" || draftTakes.has(tab);

      tab.title = typeof s.title === "string" && s.title ? s.title.slice(0, LAST_KNOWN_TITLE_MAX) : "Untitled";
      tab.dirty = !!s.dirty;
      if ("pristine" in s) tab.pristine = !!s.pristine && !restoringDraft;
      if ("docId" in s) tab.docId = typeof s.docId === "string" ? s.docId : null;

      const hasFileId = "fileId" in s && s.openRequestId === tab.openRequestId;
      const candidate = hasFileId && typeof s.fileId === "string" ? fileIds.pathOf(s.fileId) : null;
      const absPath = typeof candidate === "string" && (!canAttachFile || canAttachFile(tab, candidate)) ? candidate : null;
      if (hasFileId && (absPath || !restoringDraft)) {
        tab.openedLocalFile = absPath !== null && !restoringDraft;
        tab.fileId = absPath ? s.fileId : null;
        if (!tab.sharedAttached && (tab.source.kind !== "shared" || absPath)) {
          unindexTabSource(tab);
          tab.source = absPath ? { kind: "file", absPath } : { kind: "blank" };
          indexTabSource(tab);
        }
      }

      if (hasFileId && tab.source.kind === "file") recents.note(tab.source.absPath, tab.title);

      const w = windowsById.get(tab.windowId);
      if (w) {
        if (w.activeTabId === tab.id) applyWindowTitle(w);
        pushShellState(w.id);
      }
      persistShellState();
      try { docClaims.record(event.sender, tab); }
      catch (err) { if (TEST_MODE) console.error("[splitpage-test] doc claim failed", err); }
      documentStateChanged?.(tab);
      // why: the page names a file again only once it has finished with the one it was handed
      if (hasFileId && s.openRequestId !== undefined && !restoringDraft) contentShown?.(tab);
    });

    ipcOn("splitpage:renderer-ready", (event) => {
      const tab = tabOf(event);
      if (!tab) return;
      tab.ready = true;
      flushPendingPayload(tab);
      deliverPendingJoin(tab);
      deliverMenuCommand(tab);
      if (restoreNotice.isFor(tab.id)) restoreNotice.deliver(tab);
      // why: a handed file, a kept draft and a shared script are still to come, and each says so itself
      if (tab.launchIntent?.type === "blank" && !tab.shared && tab.openRequestId === undefined) contentShown?.(tab);
    });

    ipcHandle("splitpage:route-open", async (event, payload) => {
      const tab = tabOf(event);
      if (!tab) throw new Error("unknown tab");
      const p = payload || {};
      if (p.kind === "shared") {
        const result = routeSharedRecent(tab, p.fileId);
        if (!result) throw new Error("This shared script is unavailable.");
        return result;
      }
      if (p.kind === "file") {
        const absPath = fileIds.pathOf(p.fileId);
        if (!absPath) throw new Error("ENOENT: unknown file id");
        // why: a stat of a path on a drive that is away would freeze every window
        if (typeof absPath === "string" && !isFileCopy(absPath) && !await driveAnswersInTime(absPath)) {
          noticeRefusedFiles([{ name: path.basename(absPath), reason: "unreachable" }]);
          return { where: "cancelled" };
        }
        const result = await routeOpenPath(absPath, { fromWindowId: tab.windowId, fromTabId: tab.id });
        if (!result) throw new Error("ENOENT: file is not readable");
        return { where: result.where };
      }
      throw new Error("route-open: unknown kind");
    });

    const DRAFT_STORE_DOWN: DesktopWireFailure = { ok: false, code: "EIO" };

    ipcHandle("splitpage:draft-write", async (event, payload) => {
      const tab = tabOf(event);
      if (!tab) return { ok: false, code: "NO_TAB" };
      if (!draftStore()) return DRAFT_STORE_DOWN;
      const p: Record<string, unknown> = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
      const seq = draftFiniteNumber(p.seq);
      const baseJson = p.baseJson === undefined || p.baseJson === null ? null : p.baseJson;
      if (seq === null || typeof p.stateJson !== "string" || (baseJson !== null && typeof baseJson !== "string")) {
        return { ok: false, code: "BAD_PAYLOAD" };
      }
      if (draftBodyTooLarge(p.stateJson) || (baseJson !== null && draftBodyTooLarge(baseJson))) {
        return { ok: false, code: "TOO_LARGE" };
      }
      const written = await (draftStore() as ReturnType<typeof createDraftStore>).write(tab.id, buildDraftHeader(tab, p), p.stateJson, baseJson, seq);
      // why: a page keeps no draft of a shared script, so it has left, and the next start must open this draft
      if (written.ok && tab.sharedAttached) void detachSharedTab(tab);
      return written;
    });

    ipcHandle("splitpage:draft-discard", async (event, payload) => {
      const tab = tabOf(event);
      if (!tab) return { ok: false, code: "NO_TAB" };
      if (!draftStore()) return DRAFT_STORE_DOWN;
      const seq = draftFiniteNumber(payload && (payload as { seq?: unknown }).seq);
      if (seq === null) return { ok: false, code: "BAD_PAYLOAD" };
      if (tab.keepDraftOnClose) return { ok: false, code: "HELD" };
      return await (draftStore() as ReturnType<typeof createDraftStore>).discardClean(tab.id, seq);
    });

    ipcHandle("splitpage:draft-take", async (event) => {
      const tab = tabOf(event);
      const store = draftStore();
      if (!tab || tab.source.kind === "shared" || !store) return null;
      const take = { key: draftTakes.get(tab)?.key ?? (tab.source.kind === "file" ? pathKey(tab.source.absPath) : null) };
      draftTakes.set(tab, take);
      tab.pristine = false;
      const current = () => draftTakes.get(tab) === take && tabs.get(tab.id) === tab && tab.source.kind !== "shared";
      try {
        const taken = await store.take(tab.id);
        if (!current()) return null;
        if (!taken || taken.corrupt || taken.unsupported) return taken || null;

        const origin = (taken.header && taken.header.origin) || null;
        const filePath = origin && (origin as Record<string, unknown>).kind === "file" && typeof (origin as Record<string, unknown>).filePath === "string" ? (origin as { filePath: string }).filePath : "";
        taken.file = null;
        taken.fileProblem = null;
        if (filePath) {
          const key = pathKey(filePath);
          take.key = key;
          let settle = () => {};
          const settled = new Promise<void>(resolve => { settle = resolve; });
          try {
            // why: a stat of a lost share would stall the whole app, so the drive is asked first, off the main thread,
            // and only for a short time, because nothing typed is kept for a crash until the draft is handed over
            if (!await driveAnswersInTime(filePath)) throw new Error("the drive of the script's file does not answer");
            if (!current()) return null;
            // why: another tab's read of this file may still fail and free it; until it ends, "open elsewhere" is not known
            for (let read = draftFileReads.get(key); read && read.tabId !== tab.id && pathToTabId.get(key) === read.tabId; read = draftFileReads.get(key)) {
              await read.settled;
              if (!current()) return null;
            }
            const isFile = fs.statSync(filePath).isFile();
            if (isFile) fileKeys.reached(filePath);
            if (!isFile) {
              taken.fileProblem = "unreadable";
            } else if (tabOnFile(filePath, tab.id) || (canAttachFile && !canAttachFile(tab, filePath))) {
              taken.fileProblem = "open-elsewhere";
            } else {
              pathToTabId.set(key, tab.id);
              draftFileReads.set(key, { tabId: tab.id, settled });
              const id = fileIds.register(filePath);
              const file = await readFileEntry(id, filePath);
              if (!current() || pathToTabId.get(key) !== tab.id) return null;
              if (canAttachFile) fileIds.rememberBytes(id, file.bytes);
              unindexTabSource(tab);
              tab.fileId = id;
              tab.source = { kind: "file", absPath: filePath };
              indexTabSource(tab);
              persistShellState();
              taken.file = file;
            }
          } catch (err) {
            if (!current()) return null;
            taken.fileProblem = err && (err as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable";
          } finally {
            if (current() && !taken.file) releaseDraftPath(tab, key);
            if (draftFileReads.get(key)?.settled === settled) draftFileReads.delete(key);
            settle();
          }
        }
        return taken;
      } finally {
        if (draftTakes.get(tab) === take) draftTakes.delete(tab);
      }
    });

    ipcOn("splitpage:draft-restore-done", (event, payload) => {
      const tab = tabOf(event);
      const store = draftStore();
      if (!tab || !store) return;
      const outcome = payload && typeof payload.outcome === "string" ? payload.outcome : "";
      const action = restoreDoneAction(outcome);
      const take = draftTakes.get(tab);
      draftTakes.delete(tab);
      if (tab.launchIntent?.type === "restore-draft") tab.launchIntent = { type: "blank" };
      const fallbackKey = action === "open" && tab.pendingPayload ? pathKey(tab.pendingPayload.absPath) : null;
      if (take?.key && take.key !== fallbackKey) releaseDraftPath(tab, take.key);
      if (action === "open") {
        flushPendingPayload(tab, { force: true });
        return;
      }
      contentShown?.(tab);
      if (action === "release") {
        try { store.release(tab.id); } catch { }
      } else if (action === "separate") {
        store.keepDraftSeparately(tab.id);
      }
      tab.pendingPayload = null;
    });

    ipcOn("splitpage:draft-flushed", (event, reqId, result) => {
      const resolve = pendingDraftFlushes.get(reqId);
      if (!resolve) return;
      pendingDraftFlushes.delete(reqId);
      resolve(result && typeof result === "object" ? result : { ok: false });
    });
  }

  return { registerDocumentIpc };
}

export type { createDocumentIpc };

module.exports = { createDocumentIpc };
