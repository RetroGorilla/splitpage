"use strict";

import type { DesktopNativeFsPromises } from "./native-inputs.d.ts";

import type * as CloseKeep from "./close-keep.ts";
import type * as QuitWatchdog from "./quit-watchdog.ts";
import type * as QuitFiles from "./quit-files.ts";
import type * as UnsavedDialog from "./unsaved-dialog.ts";
import type { BrowserWindow } from "electron";
import type { DesktopCloseQuitDependencies } from "./ipc-boundaries.d.ts";
import type { DesktopMainTab, DesktopMainWindow } from "./main-types.d.ts";
import type { DesktopWireInstall } from "../shared/desktop-contract.d.ts";
import type { FileCopyProblem } from "../shared/shared-file-copy.d.ts";

const fsp: DesktopNativeFsPromises = require("node:fs/promises");
const { checkFileGone, copyKept, hearFromPages, holdKeep, mayHoldUnreadTyping, noteFailedFlush, runCloseCheck, FILE_CHECK_TIMEOUT_MS }: {
  checkFileGone: typeof CloseKeep.checkFileGone;
  copyKept: typeof CloseKeep.copyKept;
  hearFromPages: typeof CloseKeep.hearFromPages;
  holdKeep: typeof CloseKeep.holdKeep;
  mayHoldUnreadTyping: typeof CloseKeep.mayHoldUnreadTyping;
  noteFailedFlush: typeof CloseKeep.noteFailedFlush;
  runCloseCheck: typeof CloseKeep.runCloseCheck;
  FILE_CHECK_TIMEOUT_MS: typeof CloseKeep.FILE_CHECK_TIMEOUT_MS;
} = require("./close-keep.ts");
const { createQuitFiles }: { createQuitFiles: typeof QuitFiles.createQuitFiles } = require("./quit-files.ts");
const { createQuitWatchdog }: { createQuitWatchdog: typeof QuitWatchdog.createQuitWatchdog } = require("./quit-watchdog.ts");
const { unsavedTitles, unsavedDialogFor, decisionFor, stillCopyingDialog }: {
  stillCopyingDialog: typeof UnsavedDialog.stillCopyingDialog;
  unsavedTitles: typeof UnsavedDialog.unsavedTitles;
  unsavedDialogFor: typeof UnsavedDialog.unsavedDialogFor;
  decisionFor: typeof UnsavedDialog.decisionFor;
} = require("./unsaved-dialog.ts");

// why: a window close that a quit overtook must not go on, its file copy question unasked, when that quit is called off
function untilUnwanted(stillWanted: () => boolean) {
  let cancelled = false;
  return { wanted: () => !(cancelled ||= !stillWanted()), cancel: () => { cancelled = true; } };
}

type QuitCleanup = Pick<DesktopCloseQuitDependencies, "prompterShare" | "voiceHelper" | "bundleCopies" | "draftStore">;

function createQuitCleanup({ prompterShare, voiceHelper, bundleCopies, draftStore }: QuitCleanup) {
  let done = false;
  // why: a quit held to open an installer passes will-quit again, after a new copy may have marked itself running
  return () => {
    if (done) return;
    done = true;
    if (prompterShare()) (prompterShare() as NonNullable<ReturnType<typeof prompterShare>>).closeAll();
    if (voiceHelper()) (voiceHelper() as NonNullable<ReturnType<typeof voiceHelper>>).stopAll();
    const copies = bundleCopies();
    if (copies && copies.busy()) void copies.abortAll();
    if (draftStore()) { try { (draftStore() as NonNullable<ReturnType<typeof draftStore>>).markCleanExit(); } catch { } }
  };
}

function createCloseQuit({
  app, dialog,testMode: TEST_MODE, tabs, windowsById, liveWindows, tabHasFile, tabIsUnsaved, draftsHasDraft,
  requestDraftFlush, draftFlushBudgetMs: DRAFT_FLUSH_BUDGET_MS, draftStore, draftsList,
  draftsDiscardForUserDecision, draftsDiscardClean, consumeTestDialogAnswer, activateTab, focusWindow,
  destroyTabView, startInstallerNow, spawn, prompterShare, voiceHelper, bundleCopies, filesLanding, hasSharedFileCopy, chooseSharedFileCopy, closeAsked, closeCancelled
}: DesktopCloseQuitDependencies) {
  let quitConfirmed = false;
  let holdingForCopies = false;
  let copiesForced = false;
  const quitFiles = createQuitFiles(app, filesLanding, spawn);
  const cleanUpForQuit = createQuitCleanup({ prompterShare, voiceHelper, bundleCopies, draftStore });
  const sessionEndKeep = { holder: "session-end" };
  let sessionWritesFrozen = false;
  let sessionEnding = false;
  const closeConfirmedWindows = new WeakSet<BrowserWindow>();
  const installRequests: { resolve: (value: DesktopWireInstall) => void; onCancelled: () => void }[] = [];
  let installQuitWatchdog: ReturnType<typeof createQuitWatchdog> | null = null;

  const TEST_CLOSE_STAT_DELAY_MS = TEST_MODE ? Number(process.env.SPLITPAGE_TEST_CLOSE_STAT_DELAY_MS) || 0 : 0;

  function closeCheckStat(p: unknown) {
    if (TEST_CLOSE_STAT_DELAY_MS > 0) return new Promise((r) => setTimeout(r, TEST_CLOSE_STAT_DELAY_MS)).then(() => fsp.stat(p));
    return fsp.stat(p);
  }

  function tabFileGone(tab: DesktopMainTab) {
    if (!tabHasFile(tab)) return Promise.resolve(false);
    return checkFileGone(closeCheckStat, (tab.source as Extract<DesktopMainTab["source"], { kind: "file" }>).absPath, FILE_CHECK_TIMEOUT_MS);
  }

  function keepDraftsOfGoneFiles(goneTabs: DesktopMainTab[], holder: object) {
    return Promise.all(goneTabs.map((tab) => {
      holdKeep(tab, holder);
      return requestDraftFlush(tab, DRAFT_FLUSH_BUDGET_MS, true)
        .then((result) => (copyKept(result, draftsHasDraft(tab.id)) ? null : tab));
    })).then((unkept) => unkept.filter(Boolean as unknown as (tab: DesktopMainTab | null) => tab is DesktopMainTab));
  }

  function goneFileTabsOf(tabIds: (string | undefined)[]) {
    const fileTabs = tabIds.map((id) => tabs.get(id)).filter(tabHasFile) as DesktopMainTab[];
    return Promise.all(fileTabs.map(tabFileGone))
      .then((gone) => fileTabs.filter((tab, i) => gone[i] && tabs.get(tab.id) === tab));
  }

  function askAboutUnsaved(list: DesktopMainTab[], verb: string, parentWin: BrowserWindow | undefined, gone: DesktopMainTab[] = [], unanswered?: ReadonlyMap<DesktopMainTab, boolean>) {
    if (!list.length) return "discard";
    const decision = buildUnsavedDialog(list, verb, parentWin, list.filter(tab => unanswered?.get(tab) && !gone.includes(tab) && !tabIsUnsaved(tab)).length);
    if (decision === "review") reviewFirstUnsaved(list, gone);
    return decision;
  }

  function reportCloseCheckFailure(verb: string, err: unknown) {
    console.error(`[splitpage] close check failed (${verb}): ${(err && (err as Error).stack) || err}`);
  }

  function askBeforeClosing(tabIdsNow: Parameters<typeof runCloseCheck>[1], verb: string, parentOf: Parameters<typeof runCloseCheck>[3], stillWanted: () => boolean) {
    const unanswered = new Map<DesktopMainTab, boolean>();
    const { wanted, cancel } = untilUnwanted(stillWanted);
    const io: CloseKeep.CloseCheckIo = {
      tabs, keepDraftsOfGoneFiles, report: reportCloseCheckFailure, unsavedTabsOf: (ids, gone) => unsavedTabsOf(ids, gone, unanswered),
      askAboutUnsaved: (list, verb, parent, gone) => askAboutUnsaved(list, verb, parent, gone, unanswered),
      async goneFileTabsOf(ids: Parameters<typeof goneFileTabsOf>[0]) {
        const shared = ids.map(id => tabs.get(id)).filter((tab): tab is DesktopMainTab => tab?.source?.kind === "shared" && !!tab.sharedAttached);
        const copies = new Set(shared.filter(tab => hasSharedFileCopy?.(tab)));
        await Promise.all(shared.filter(tab => !copies.has(tab)).map(async tab => {
          noteFailedFlush(unanswered, tab, await requestDraftFlush(tab, DRAFT_FLUSH_BUDGET_MS));
        }));
        for (const tab of copies) {
          let mode: "check" | "new" = "check";
          while (wanted()) {
            const result = await requestDraftFlush(tab, 30_000, false, mode) as {
                ok?: boolean; fileCopyProblem?: FileCopyProblem;
              };
            if (!result.ok) { noteFailedFlush(unanswered, tab, result); break; }
            if (!result.fileCopyProblem || !chooseSharedFileCopy || !wanted()) break;
            const choice = await chooseSharedFileCopy(tab, result.fileCopyProblem, verb);
            if (choice === "continue") break;
            if (choice === "cancel") { cancel(); return []; }
            mode = choice === "new" ? "new" : "check";
          }
        }
        const heard = hearFromPages(ids.map(id => tabs.get(id)), tab => requestDraftFlush(tab, DRAFT_FLUSH_BUDGET_MS), unanswered);
        return (await Promise.all([goneFileTabsOf(ids), heard]))[0];
      }
    };
    return runCloseCheck(io, tabIdsNow, verb, parentOf, wanted);
  }

  function unsavedTabsOf(tabIds: (string | undefined)[], gone: DesktopMainTab[], unanswered?: ReadonlyMap<DesktopMainTab, boolean>) {
    const out: DesktopMainTab[] = [];
    for (const id of tabIds) {
      const tab = tabs.get(id);
      if (tabIsUnsaved(tab) || (tab && (gone.includes(tab) || unanswered?.has(tab)))) out.push(tab as DesktopMainTab);
    }
    return out;
  }

  function allTabsInOrder() {
    const out: string[] = [];
    for (const w of windowsById.values()) for (const id of w.tabIds) if (tabs.has(id)) out.push(id);
    return out;
  }

  function buildUnsavedDialog(list: DesktopMainTab[], verb: string, parentWin: BrowserWindow | undefined, silent: number) {
    if (TEST_MODE) process.stderr.write(`[splitpage] test question (${verb}): ${JSON.stringify(list.map((tab) => tab.id))}\n`);
    const answer = consumeTestDialogAnswer();
    if (answer === "confirm") return "discard";
    if (answer === "cancel") return "cancel";
    if (answer === "review") return "review";
    if (answer === "throw") throw new Error("test: the unsaved-changes question failed");

    const spec = unsavedDialogFor(list.length, verb, list.length === 1 ? [] : unsavedTitles(list, draftsList), silent);
    return decisionFor(spec, dialog.showMessageBoxSync(parentWin, spec.options));
  }

  function reviewFirstUnsaved(list: DesktopMainTab[], gone: DesktopMainTab[]) {
    const first = list[0];
    if (!first || !tabs.has(first.id)) return;
    activateTab(first.id);
    focusWindow(first.windowId);
    if (!gone.includes(first)) return;
    const win = windowsById.get(first.windowId)?.win;
    dialog.showMessageBoxSync(win && !win.isDestroyed() ? win : undefined, {
      type: "warning",
      buttons: ["OK"],
      defaultId: 0,
      cancelId: 0,
      title: "Splitpage",
      message: "This file is unavailable",
      detail: `${first.title || "Untitled"}\n\nThe file may have been moved, deleted, or become unreadable. Your script is still open. Choose Save a copy to save it to a new file.`
    });
  }

  function askAboutCopies(parentWin: BrowserWindow | undefined): "wait" | "quit-anyway" {
    if (TEST_MODE) process.stderr.write("[splitpage] test question (copies)\n");
    const answer = consumeTestDialogAnswer();
    if (answer === "wait" || answer === "quit-anyway") return answer;
    return dialog.showMessageBoxSync(parentWin, stillCopyingDialog()) === 1 ? "quit-anyway" : "wait";
  }

  function holdForCopies(event: { preventDefault: () => void }, parentWin: BrowserWindow | undefined, resume: () => void): boolean {
    if (holdingForCopies) { event.preventDefault(); return true; }
    const copies = bundleCopies();
    if (!copies || !copies.busy()) { copiesForced = false; return false; }
    if (copiesForced) return false;
    event.preventDefault();
    holdingForCopies = true;
    copiesForced = askAboutCopies(parentWin) === "quit-anyway";
    const settled = copiesForced ? copies.abortAll() : copies.idle();
    settled.then(() => {
      holdingForCopies = false;
      resume();
    }, () => { holdingForCopies = false; });
    return true;
  }

  function settleDraftsForClose(tabIds: (string | undefined)[], discardUnsaved: boolean, reason: string) {
    const unsaved: (string | undefined)[] = [];
    const clean: (string | undefined)[] = [];
    for (const id of tabIds) {
      const tab = tabs.get(id);
      if (!tab) continue;
      if (tab.crashedNotReloaded || tab.keepDraftOnClose || tab.source?.kind === "shared") continue;
      if (tabIsUnsaved(tab)) unsaved.push(id); else clean.push(id);
    }
    if (discardUnsaved && unsaved.length) draftsDiscardForUserDecision(unsaved, reason);
    for (const id of clean) draftsDiscardClean(id);
  }

  function attachWindowClose(win: BrowserWindow, rec: DesktopMainWindow) {
    // why: The old window record must finish teardown before a fresh macOS window can replace its saved layout.
    if (process.platform === "darwin" && !quitFiles.checking() && !quitConfirmed && !sessionEnding
      && windowsById.size === 1 && windowsById.get(rec.id) === rec) sessionWritesFrozen = false;
    win.on("close", (event) => {
      if (quitConfirmed || sessionEnding) {
        closeConfirmedWindows.add(win);
        return;
      }
      if (closeConfirmedWindows.has(win)) return;
      if (rec.closeKeepingDrafts) { event.preventDefault(); return; }
      if (!liveWindows().some((w) => w.win !== win) && holdForCopies(event, win, () => { if (!win.isDestroyed()) win.close(); })) return;

      const tabIds = rec.tabIds.slice();
      const confirmClose = (closing: (string | undefined)[]) => {
        const othersOpen = liveWindows().some((w) => w.win !== win);
        settleDraftsForClose(closing, true, "close-without-saving");
        if (!othersOpen) sessionWritesFrozen = true;
        closeConfirmedWindows.add(win);
      };

      if (!tabIds.some(needsCloseCheck)) {
        if (askAboutUnsaved(unsavedTabsOf(tabIds, []), "Close window", win) !== "discard") { copiesForced = false; event.preventDefault(); return; }
        confirmClose(tabIds);
        return;
      }

      event.preventDefault();
      rec.closeKeepingDrafts = true;
      closeAsked?.(tabIds);
      const parent = () => (win.isDestroyed() ? undefined : win);
      askBeforeClosing(() => rec.tabIds.slice(), "Close window", parent, () => !!rec.closeKeepingDrafts && !quitFiles.checking() && !quitConfirmed && !sessionEnding).then(({ answer, tabIds: closing }) => {
        rec.closeKeepingDrafts = false;
        if (answer !== "discard") { copiesForced = false; closeCancelled?.(rec.tabIds); }
        if (answer !== "discard" || win.isDestroyed()) return;
        confirmClose(closing);
        win.close();
      });
    });

    win.on("session-end", () => {
      if (sessionEnding) return;
      sessionEnding = true;
      sessionWritesFrozen = true;
      if (draftStore()) { try { (draftStore() as NonNullable<ReturnType<typeof draftStore>>).markSessionEnd(); } catch { } }
      const flushes: ReturnType<typeof requestDraftFlush>[] = [];
      for (const tab of tabs.values()) {
        if (!tab.view || tab.view.webContents.isDestroyed()) continue;
        if (tab.dirty || !tabHasFile(tab)) {
          flushes.push(requestDraftFlush(tab, DRAFT_FLUSH_BUDGET_MS));
          continue;
        }
        flushes.push(tabFileGone(tab).then((gone) => {
          if (gone) holdKeep(tab, sessionEndKeep);
          return requestDraftFlush(tab, DRAFT_FLUSH_BUDGET_MS, gone);
        }));
      }
      Promise.all(flushes).then((results) => {
        if (!TEST_MODE) return;
        const ok = results.filter((r) => r && (r as { ok?: unknown }).ok).length;
        process.stderr.write(`[splitpage] session-end flush: ${ok}/${results.length} tabs answered\n`);
      });
    });
  }

  function requestCloseTabs(tabIds: (string | undefined)[], verb: "Close tab" | "Close tabs") {
    const closing = tabIds.map((id) => tabs.get(id)).filter((tab): tab is DesktopMainTab => !!tab && !tab.closeKeepingDraft);
    const first = closing[0];
    if (!first) return;
    const w = windowsById.get(first.windowId);
    if (w && w.tabIds.length === 1) {
      if (!w.win.isDestroyed()) w.win.close();
      return;
    }
    const ids = closing.map((tab) => tab.id);
    const parent = () => (w && !w.win.isDestroyed() ? w.win : undefined);
    const close = (confirmed: (string | undefined)[]) => {
      const kept = w?.tabIds.find((id) => !confirmed.includes(id));
      if (verb === "Close tabs" && kept && confirmed.includes(w?.activeTabId as string)) activateTab(kept);
      settleDraftsForClose(confirmed, true, "leave-without-saving");
      confirmed.forEach(destroyTabView);
    };
    if (!ids.some(needsCloseCheck)) {
      if (askAboutUnsaved(unsavedTabsOf(ids, []), verb, parent()) === "discard") close(ids);
      return;
    }
    for (const tab of closing) tab.closeKeepingDraft = true;
    closeAsked?.(ids);
    const windowClosing = () => !!windowsById.get(first.windowId)?.closeKeepingDrafts;
    const present = () => closing.filter((tab) => tab.closeKeepingDraft && tabs.get(tab.id) === tab).map((tab) => tab.id);
    askBeforeClosing(present, verb, parent, () => present().length > 0 && !quitFiles.checking() && !quitConfirmed && !sessionEnding && !windowClosing()).then(({ answer, tabIds: confirmed }) => {
      for (const tab of closing) tab.closeKeepingDraft = false;
      if (answer === "discard") close(confirmed);
      closeCancelled?.(ids);
    });
  }

  function requestCloseOtherTabs(keptId: string) {
    const w = windowsById.get(tabs.get(keptId)?.windowId);
    if (w) requestCloseTabs(w.tabIds.filter((id) => id !== keptId), "Close tabs");
  }

  function takeInstallRequests() {
    installQuitWatchdog?.stop();
    installQuitWatchdog = null;
    return installRequests.splice(0);
  }

  function cancelInstall() {
    for (const request of takeInstallRequests()) {
      request.resolve({ ok: false, error: "quit-cancelled" });
      request.onCancelled();
    }
  }

  function quitToInstall(onCancelled: () => void) {
    return new Promise<DesktopWireInstall>((resolve) => {
      installRequests.push({ resolve, onCancelled });
      if (installRequests.length > 1) return;
      app.quit();
      if (installRequests.length) installQuitWatchdog = createQuitWatchdog(3000,
        () => quitFiles.checking() || holdingForCopies || quitFiles.waiting(), cancelInstall);
    });
  }

  function registerQuitHandlers() {
    app.on("before-quit", (event) => {
      if (sessionEnding) return;
      if (quitConfirmed) return;
      if (quitFiles.checking()) { event.preventDefault(); return; }
      const front = liveWindows().find((w) => !w.win.isDestroyed());
      if (holdForCopies(event, front ? front.win : undefined, () => app.quit())) return;

      const tabIds = allTabsInOrder();
      const parentOf = (list: DesktopMainTab[]) => {
        const w = list.length ? windowsById.get((list[0] as DesktopMainTab).windowId) : null;
        return w && !w.win.isDestroyed() ? w.win : undefined;
      };
      const stayOpen = () => {
        copiesForced = false;
        quitConfirmed = false;
        sessionWritesFrozen = false;
        cancelInstall();
      };
      const confirmQuit = (quitting: (string | undefined)[]) => {
        settleDraftsForClose(quitting, true, "quit-without-saving");
        quitConfirmed = true;
        sessionWritesFrozen = true;
      };

      if (!tabIds.some(needsCloseCheck) && !unsavedTabsOf(tabIds, []).length) {
        confirmQuit(tabIds);
        return;
      }

      event.preventDefault();
      const check = quitFiles.startCheck(() => !sessionEnding && !installRequests.length);
      askBeforeClosing(allTabsInOrder, "Quit", parentOf, () => !sessionEnding && check.wanted()).then(({ answer, tabIds: quitting }) => {
        if (!check.end()) { copiesForced = false; return; }
        if (sessionEnding) return;
        if (answer !== "discard") { stayOpen(); return; }
        installQuitWatchdog?.restart();
        confirmQuit(quitting);
        app.quit();
      });
    });

    app.on("window-all-closed", () => {
      if (process.platform !== "darwin") app.quit();
    });

    app.on("will-quit", (event) => {
      if (quitFiles.hold(event)) return;
      const requests = takeInstallRequests();
      quitFiles.relaunch(requests.length > 0);
      if (requests.length) {
        const started = startInstallerNow(event, quitFiles.handover);
        for (const request of requests) request.resolve(started.ok ? { ok: true, quitting: true } : started);
      }
      cleanUpForQuit();
    });
  }

  function needsCloseCheck(id: string | undefined) {
    const tab = tabs.get(id);
    return tab?.source?.kind === "shared" || tabHasFile(tab) || mayHoldUnreadTyping(tab);
  }

  return {
    isQuitConfirmed: () => quitConfirmed,
    isClosing: () => quitConfirmed || quitFiles.checking() || holdingForCopies || sessionEnding,
    isSessionEnding: () => sessionEnding,
    sessionWritesAreFrozen: () => sessionWritesFrozen,
    closeConfirmedWindows,
    attachWindowClose,
    requestCloseTab: (tabId: string | undefined) => requestCloseTabs([tabId], "Close tab"),
    requestCloseOtherTabs,
    quitToInstall,
    registerQuitHandlers,
    callOffQuit: quitFiles.callOffCheck,
    onSecondInstance: quitFiles.onSecondInstance
  };
}

export type { createCloseQuit };

module.exports = { createCloseQuit };
