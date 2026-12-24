"use strict";

import type { WebContents } from "electron";
import type { DesktopMainTab, DesktopMainWindow, DesktopLookupMap } from "./main-types.d.ts";

interface PageFullScreenDependencies {
  windowsById: DesktopLookupMap<string, DesktopMainWindow>;
}

interface Held {
  contents: WebContents;
  windowId: string;
  restoreWindow: boolean;
}

function createPageFullScreen({ windowsById }: PageFullScreenDependencies) {
  const fullBefore = new Map<string, boolean>();
  const held = new Map<string, Held>();

  // why: by the time a page says it is full screen the window already is, so the permission request looks first
  function asked(tab: DesktopMainTab): void {
    const win = windowsById.get(tab.windowId)?.win;
    if (win && !win.isDestroyed() && !held.has(tab.id)) fullBefore.set(tab.id, win.isFullScreen());
  }

  function entered(tab: DesktopMainTab, contents: WebContents): void {
    held.set(tab.id, { contents, windowId: tab.windowId, restoreWindow: fullBefore.get(tab.id) === false });
  }

  function exited(tabId: string): void {
    held.delete(tabId);
    fullBefore.delete(tabId);
  }

  function windowLeft(windowId: string): void {
    for (const entry of held.values()) if (entry.windowId === windowId) entry.restoreWindow = false;
  }

  function leave(tabId: string | undefined): void {
    const entry = held.get(tabId as string);
    if (!entry) return;
    exited(tabId as string);
    const win = windowsById.get(entry.windowId)?.win;
    // why: Electron keeps the window full screen when the page that asked for it is closed
    if (entry.restoreWindow && win && !win.isDestroyed()) win.setFullScreen(false);
    if (entry.contents.isDestroyed() || entry.contents.isCrashed()) return;
    entry.contents.executeJavaScript("document.fullscreenElement && document.exitFullscreen(); 0").catch(() => {});
  }

  function leaveOthers(windowId: string, shownTabId: string): void {
    for (const [tabId, entry] of held) if (entry.windowId === windowId && tabId !== shownTabId) leave(tabId);
  }

  return { asked, entered, exited, windowLeft, leave, leaveOthers };
}

export type { createPageFullScreen };

module.exports = { createPageFullScreen };
