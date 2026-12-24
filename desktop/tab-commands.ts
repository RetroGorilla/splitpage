"use strict";

import type * as Electron from "electron";
import type { DesktopMainTab, DesktopMainWindow } from "./main-types.d.ts";
import type { SharedScriptIdentity } from "../shared/shared-script.ts";
import type { RefusedLaunchFile } from "./file-service.ts";
import type * as NodeFs from "node:fs";
import type * as NodePath from "node:path";

const fs: typeof NodeFs = require("node:fs");
const path: typeof NodePath = require("node:path");

type ClosedTab = { kind: "file"; absPath: string } | ({ kind: "shared" } & SharedScriptIdentity);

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
  noticeRefusedFiles: (refused: RefusedLaunchFile[]) => void;
  popup: (template: Electron.MenuItemConstructorOptions[], window: Electron.BrowserWindow | undefined) => void;
}

function closedTabOf(tab: DesktopMainTab): ClosedTab | null {
  const source = tab.source;
  if (source.kind === "shared") return { kind: "shared", deployment: source.deployment, script: source.script };
  if (source.kind === "file" && typeof source.absPath === "string" && source.absPath) return { kind: "file", absPath: source.absPath };
  return null;
}

function sameClosedTab(a: ClosedTab, b: ClosedTab): boolean {
  if (a.kind === "file") return b.kind === "file" && a.absPath === b.absPath;
  return b.kind === "shared" && a.deployment === b.deployment && a.script === b.script;
}

function isFile(absPath: string): boolean {
  try { return fs.statSync(absPath).isFile(); } catch { return false; }
}

function createTabCommands(deps: TabCommandsDependencies) {
  const closed: ClosedTab[] = [];

  function remember(tab: DesktopMainTab): void {
    const entry = closedTabOf(tab);
    if (!entry) return;
    const at = closed.findIndex(other => sameClosedTab(entry, other));
    if (at !== -1) closed.splice(at, 1);
    closed.push(entry);
    if (closed.length > CLOSED_TABS_KEPT) closed.shift();
  }

  function reopenFile(absPath: string): void {
    if (isFile(absPath)) {
      const window = deps.focusedWindow() ?? deps.createTabWindow();
      void deps.openFile(absPath, window.id);
      return;
    }
    const open = deps.tabOnFile(absPath);
    if (!open) {
      deps.noticeRefusedFiles([{ name: path.basename(absPath), reason: "missing" }]);
      return;
    }
    deps.activateTab(open.id);
    deps.focusWindow(open.windowId);
  }

  function reopen(): void {
    for (let entry = closed.pop(); entry; entry = closed.pop()) {
      if (entry.kind === "file") return reopenFile(entry.absPath);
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

  return { remember, reopen, goTo, menu, showTabMenu };
}

export type { createTabCommands };

module.exports = { createTabCommands };
