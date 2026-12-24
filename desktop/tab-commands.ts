"use strict";

import type * as Electron from "electron";
import type { DesktopMainTab, DesktopMainWindow } from "./main-types.d.ts";
import type { SharedScriptIdentity } from "../shared/shared-script.ts";
import type { RefusedLaunchFile } from "./file-service.ts";
import type * as UnreachableTabs from "./unreachable-tabs.ts";
import type * as NodePath from "node:path";

const path: typeof NodePath = require("node:path");
const { lookInTime }: { lookInTime: typeof UnreachableTabs.lookInTime } = require("./unreachable-tabs.ts");

type ClosedTab = { tabId: string } & ({ kind: "file"; absPath: string } | { kind: "blank" } | ({ kind: "shared" } & SharedScriptIdentity));

const CLOSED_TABS_KEPT = 25;

interface TabCommandsDependencies {
  windowsById: { get: (id: unknown) => DesktopMainWindow | undefined };
  tabs: { get: (id: unknown) => DesktopMainTab | undefined };
  focusedWindow: () => DesktopMainWindow | null | undefined;
  createTabWindow: () => DesktopMainWindow;
  activateTab: (tabId: string) => void;
  focusWindow: (windowId: string) => void;
  requestCloseTab: (tabId: string) => void;
  requestCloseOtherTabs: (tabId: string) => void;
  cycleTab: (windowId: string, delta: number) => void;
  tabOnFile: (absPath: string) => DesktopMainTab | null | undefined;
  openFile: (absPath: string, windowId: string) => unknown;
  sharedKept: (identity: SharedScriptIdentity) => boolean;
  openShared: (identity: SharedScriptIdentity) => void;
  hasDraft: (tabId: string) => boolean;
  openDraft: (tabId: string, source: DesktopMainTab["source"], windowId: string) => void;
  noticeRefusedFiles: (refused: RefusedLaunchFile[]) => void;
  popup: (template: Electron.MenuItemConstructorOptions[], window: Electron.BrowserWindow | undefined) => void;
}

function closedTabOf({ id: tabId, source }: DesktopMainTab): ClosedTab | null {
  if (source.kind === "shared") return { tabId, kind: "shared", deployment: source.deployment, script: source.script };
  if (source.kind === "file" && typeof source.absPath === "string" && source.absPath) return { tabId, kind: "file", absPath: source.absPath };
  return null;
}

function sameClosedTab(a: ClosedTab, b: ClosedTab): boolean {
  if (a.kind === "blank") return a.tabId === b.tabId;
  if (a.kind === "file") return b.kind === "file" && a.absPath === b.absPath;
  return b.kind === "shared" && a.deployment === b.deployment && a.script === b.script;
}

function createTabCommands(deps: TabCommandsDependencies) {
  const closed: ClosedTab[] = [];

  function drop(gone: (entry: ClosedTab) => boolean): void {
    const at = closed.findIndex(gone);
    if (at !== -1) closed.splice(at, 1);
  }

  // why: an earlier tab of the same file may hold a draft that only its own entry leads to
  function push(entry: ClosedTab): void {
    drop(other => sameClosedTab(entry, other) && !deps.hasDraft(other.tabId));
    closed.push(entry);
    if (closed.length > CLOSED_TABS_KEPT) closed.shift();
  }

  // why: a tab is noted when its close is asked for and again when it goes, and keeps the place of the first
  function remember(tab: DesktopMainTab): void {
    const entry = closedTabOf(tab) ?? (deps.hasDraft(tab.id) ? { tabId: tab.id, kind: "blank" as const } : null);
    if (entry && closed.some(other => other.tabId === tab.id && sameClosedTab(entry, other))) return;
    drop(other => other.tabId === tab.id);
    if (entry) push(entry);
  }

  function closeAsked(tabIds: readonly string[]): void {
    for (const id of tabIds) {
      const tab = deps.tabs.get(id);
      if (tab) remember(tab);
    }
  }

  function closeCancelled(tabIds: readonly string[]): void {
    for (const id of tabIds) if (deps.tabs.get(id)) drop(entry => entry.tabId === id);
  }

  function show(tab: DesktopMainTab): void {
    deps.activateTab(tab.id);
    deps.focusWindow(tab.windowId);
  }

  function cancelClose(tab: DesktopMainTab): void {
    tab.closeKeepingDraft = false;
    const window = deps.windowsById.get(tab.windowId);
    if (window) window.closeKeepingDrafts = false;
    show(tab);
  }

  function reopenDraft(entry: ClosedTab): void {
    const window = deps.focusedWindow() ?? deps.createTabWindow();
    const source = entry.kind === "file" && !deps.tabOnFile(entry.absPath) ? { kind: entry.kind, absPath: entry.absPath } : { kind: "blank" as const };
    deps.openDraft(entry.tabId, source, window.id);
  }

  async function reopenFile(entry: Extract<ClosedTab, { kind: "file" }>): Promise<void> {
    const { absPath } = entry;
    const found = await lookInTime(absPath);
    if (found === "ok") {
      const window = deps.focusedWindow() ?? deps.createTabWindow();
      void deps.openFile(absPath, window.id);
      return;
    }
    const open = deps.tabOnFile(absPath);
    if (open) return show(open);
    if (found === "unreachable") push(entry);
    deps.noticeRefusedFiles([{ name: path.basename(absPath), reason: found === "unreachable" ? found : "missing" }]);
  }

  function reopen(): void {
    for (let entry = closed.pop(); entry; entry = closed.pop()) {
      const closing = deps.tabs.get(entry.tabId);
      if (closing) return cancelClose(closing);
      if (entry.kind !== "shared" && deps.hasDraft(entry.tabId)) return reopenDraft(entry);
      if (entry.kind === "blank") continue;
      if (entry.kind === "file") return void reopenFile(entry);
      const identity = { deployment: entry.deployment, script: entry.script };
      if (deps.sharedKept(identity)) return deps.openShared(identity);
    }
  }

  function goTo(position: number): void {
    const window = deps.focusedWindow();
    if (!window) return;
    const tabId = position === 9 ? window.tabIds[window.tabIds.length - 1] : window.tabIds[position - 1];
    if (tabId && tabId !== window.activeTabId) deps.activateTab(tabId);
  }

  function inFocusedWindow(run: (window: DesktopMainWindow) => void): () => void {
    return () => {
      const window = deps.focusedWindow();
      if (window) run(window);
    };
  }

  function menu(): Electron.MenuItemConstructorOptions {
    return {
      label: "Tab",
      submenu: [
        {
          label: "Close Tab",
          accelerator: "CmdOrCtrl+W",
          click: inFocusedWindow(window => { if (window.activeTabId) deps.requestCloseTab(window.activeTabId); })
        },
        { label: "Reopen Closed Tab", accelerator: "CmdOrCtrl+Shift+T", click: reopen },
        { type: "separator" },
        { label: "Next Tab", accelerator: "Control+Tab", click: inFocusedWindow(window => deps.cycleTab(window.id, 1)) },
        { label: "Previous Tab", accelerator: "Control+Shift+Tab", click: inFocusedWindow(window => deps.cycleTab(window.id, -1)) },
        {
          label: "Go to Tab",
          submenu: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(position => ({
            label: position === 9 ? "Last Tab" : "Tab " + position,
            accelerator: "CmdOrCtrl+" + position,
            click: () => goTo(position)
          }))
        }
      ]
    };
  }

  function showTabMenu(tabId: string): void {
    const tab = deps.tabs.get(tabId);
    const window = tab && deps.windowsById.get(tab.windowId);
    if (!window) return;
    deps.popup([
      { label: "Close", click: () => deps.requestCloseTab(tabId) },
      { label: "Close others", enabled: window.tabIds.length > 1, click: () => deps.requestCloseOtherTabs(tabId) }
    ], window.win);
  }

  return { remember, closeAsked, closeCancelled, cancelClose, reopen, goTo, menu, showTabMenu };
}

export type { createTabCommands };

module.exports = { createTabCommands };
