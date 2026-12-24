"use strict";

import type { Rectangle, WebContents } from "electron";
import type { DesktopNativePath } from "./native-inputs.d.ts";
import type { DesktopMainTab, DesktopMainWindow, DesktopLookupMap } from "./main-types.d.ts";
import type { createNoticePage as CreateNoticePage, NoticePageDependencies } from "./notice-page.ts";

const path: DesktopNativePath = require("node:path");
const { createNoticePage }: { createNoticePage: typeof CreateNoticePage } = require("./notice-page.ts");

const RELOAD_MAX = 2;
const RELOAD_WINDOW_MS = 60 * 1000;

interface CrashedTabsDependencies extends NoticePageDependencies {
  windowsById: DesktopLookupMap<string, DesktopMainWindow>;
  closing: () => boolean;
  payloadForSource: (source: DesktopMainTab["source"]) => DesktopMainTab["pendingPayload"];
  layoutWindow: (windowId: string) => void;
  activateTab: (tabId: string) => void;
  applyWindowTitle: (w: DesktopMainWindow) => void;
  pushShellState: (windowId: string) => void;
}

function createCrashedTabs({
  WebContentsView, background, windowsById, closing, payloadForSource, layoutWindow, activateTab, applyWindowTitle,
  pushShellState
}: CrashedTabsDependencies) {
  const pages = new Map<string, ReturnType<typeof createNoticePage>>();

  function reload(tab: DesktopMainTab, contents: WebContents): void {
    tab.crashedNotReloaded = false;
    tab.pendingPayload = payloadForSource(tab.source);
    try { contents.reload(); } catch { tab.crashedNotReloaded = true; }
  }

  function gone(tab: DesktopMainTab, contents: WebContents): void {
    const now = Date.now();
    tab.reloadTimes = tab.reloadTimes.filter((t) => now - t < RELOAD_WINDOW_MS);
    const w = windowsById.get(tab.windowId);
    const windowAlive = !!(w && !w.win.isDestroyed());
    tab.ready = false;

    if (tab.reloadTimes.length >= RELOAD_MAX || !windowAlive || closing()) {
      tab.crashedNotReloaded = true;
      if (!windowAlive) return;
      applyWindowTitle(w);
      pushShellState(w.id);
      if (closing()) return;
      layoutWindow(w.id);
      // why: a dead renderer passes no key on to the menu, so F11 would not leave full screen until the page has focus
      if (w.activeTabId === tab.id && w.win.isFocused()) pages.get(tab.id)?.view.webContents.focus();
      return;
    }

    tab.reloadTimes.push(now);
    reload(tab, contents);
  }

  function retry(tab: DesktopMainTab): void {
    const contents = tab.view?.webContents;
    if (!pages.has(tab.id) || !contents || contents.isDestroyed()) return;
    tab.reloadTimes = [];
    reload(tab, contents);
    activateTab(tab.id);
  }

  function drop(tabId: string | undefined): void {
    const page = pages.get(tabId as string);
    if (!page) return;
    pages.delete(tabId as string);
    page.close();
  }

  function cover(tab: DesktopMainTab, w: DesktopMainWindow, active: boolean, bounds: Rectangle): boolean {
    if (!tab.crashedNotReloaded) {
      drop(tab.id);
      return false;
    }
    let page = pages.get(tab.id);
    if (!page && active) {
      // why: the page is closed by what its own link does, which must not happen while it is still handling the click
      const made = createNoticePage({ WebContentsView, background }, () => setImmediate(() => retry(tab)));
      const file = tab.source.kind === "file" ? path.basename(String(tab.source.absPath)) : "";
      try {
        made.show([(tab.title || file || "This tab") + " crashed and was not reloaded."], "Reload");
        pages.set(tab.id, page = made);
      } catch {
        made.close();
      }
    }
    tab.view?.setVisible(false);
    page?.place(w.win, active, bounds);
    return true;
  }

  const page = (tabId: string) => pages.get(tabId)?.view;

  return { gone, cover, drop, page };
}

export type { createCrashedTabs };

module.exports = { createCrashedTabs };
