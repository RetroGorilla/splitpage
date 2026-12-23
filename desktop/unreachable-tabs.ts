"use strict";

import type { BrowserWindow, Rectangle, WebContentsView } from "electron";
import type { DesktopNativeFsPromises, DesktopNativePath } from "./native-inputs.d.ts";
import type { DesktopMainTab, DesktopMainWindow, DesktopLookupMap } from "./main-types.d.ts";
import type { createRestoreNotice } from "./restore-notice.ts";

const path: DesktopNativePath = require("node:path");
const fsp: DesktopNativeFsPromises = require("node:fs/promises");

const LOOK_LIMIT_MS = 2000;
const RETRY_URL = "splitpage-retry:";

type Look = "ok" | "missing" | "unreadable" | "unreachable";

interface UnreachableDependencies {
  WebContentsView: typeof WebContentsView;
  tabs: DesktopLookupMap<string, DesktopMainTab>;
  windowsById: DesktopLookupMap<string, DesktopMainWindow>;
  fileKeys: { reached: (absPath: string) => void };
  restoreNotice: Pick<ReturnType<typeof createRestoreNotice>, "set" | "deliver">;
  openView: (tab: DesktopMainTab, w: DesktopMainWindow) => void;
  layoutWindow: (windowId: string) => void;
  createTab: (windowId: string, opts: { source: { kind: "blank" }; launchIntent: { type: "blank" } }) => unknown;
  destroyTabView: (tabId: string) => void;
}

interface Held {
  tabId: string;
  eager: boolean;
  unreachable: boolean;
  looking: Promise<Look> | null;
  view: WebContentsView | null;
  host: BrowserWindow | null;
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code ?? "";

function rootOf(absPath: string): string {
  const volume = process.platform === "darwin" ? /^\/Volumes\/[^/]+/.exec(absPath) : null;
  return volume ? volume[0] : path.parse(absPath).root;
}

function answers(root: string): Promise<boolean> {
  return fsp.stat(root).then(() => true, (error) => ["EACCES", "EPERM"].includes(codeOf(error)));
}

function driveAnswersInTime(absPath: string): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), LOOK_LIMIT_MS); });
  return Promise.race([answers(rootOf(absPath)), late]).finally(() => clearTimeout(timer));
}

// why: only a file whose drive answers and says it has no such file is gone; every other silence keeps the tab
async function look(absPath: string, root: Promise<boolean>): Promise<Look> {
  if (!await root) return "unreachable";
  try { return (await fsp.stat(absPath)).isFile() ? "ok" : "unreadable"; }
  catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(codeOf(error))) return "missing";
    return ["EACCES", "EPERM"].includes(codeOf(error)) ? "unreadable" : "unreachable";
  }
}

function pageFor(name: string, unreachable: boolean): string {
  const safe = name.replace(/[&<>"]/g, (c) => "&#" + c.charCodeAt(0) + ";");
  const body = unreachable
    ? "<p>Splitpage cannot reach " + safe + ".<br>The drive or network it is on may be offline. The tab is kept.</p>"
      + "<a href=\"" + RETRY_URL + "\">Try again</a>"
    : "<p>Opening " + safe + "…</p>";
  return "data:text/html;charset=utf-8," + encodeURIComponent("<!doctype html><meta name=\"color-scheme\" content=\"light dark\">"
    + "<style>body{font:15px system-ui,sans-serif;display:flex;flex-direction:column;align-items:center;"
    + "justify-content:center;height:100vh;margin:0;text-align:center}a{border:1px solid;border-radius:6px;"
    + "padding:6px 16px;color:inherit;text-decoration:none}</style>" + body);
}

function createUnreachableTabs({
  WebContentsView, tabs, windowsById, fileKeys, restoreNotice, openView, layoutWindow, createTab, destroyTabView
}: UnreachableDependencies) {
  const held = new Map<string, Held>();

  function hold(tabId: string, eager: boolean): void {
    held.set(tabId, { tabId, eager, unreachable: false, looking: null, view: null, host: null });
  }

  function fileOf(entry: Held): string | null {
    const source = tabs.get(entry.tabId)?.source;
    return source?.kind === "file" && typeof source.absPath === "string" ? source.absPath : null;
  }

  function closePage(entry: Held): void {
    const view = entry.view;
    entry.view = null;
    if (!view) return;
    try { entry.host?.contentView.removeChildView(view); } catch { }
    try { if (!view.webContents.isDestroyed()) view.webContents.close(); } catch { }
  }

  function show(entry: Held): void {
    const file = fileOf(entry);
    if (entry.view && file) entry.view.webContents.loadURL(pageFor(path.basename(file), entry.unreachable))?.catch?.(() => {});
  }

  function release(entry: Held): void {
    const tab = tabs.get(entry.tabId);
    held.delete(entry.tabId);
    closePage(entry);
    const w = tab && windowsById.get(tab.windowId);
    if (!tab || !w) return;
    if (entry.eager && !tab.view && w.activeTabId !== tab.id) openView(tab, w);
    layoutWindow(w.id);
  }

  function drop(tabId: string | undefined): void {
    const entry = held.get(tabId as string);
    if (!entry) return;
    held.delete(entry.tabId);
    closePage(entry);
  }

  function discard(tabId: string): void {
    const tab = tabs.get(tabId);
    const w = tab && windowsById.get(tab.windowId);
    if (!w) return;
    if (w.tabIds.length === 1) createTab(w.id, { source: { kind: "blank" }, launchIntent: { type: "blank" } });
    destroyTabView(tabId);
  }

  function apply(entry: Held, result: Look): { name: string; reason: "missing" | "unreadable" } | null {
    const file = fileOf(entry);
    if (held.get(entry.tabId) !== entry || !file) return null;
    if (result === "ok") {
      fileKeys.reached(file);
      release(entry);
      return null;
    }
    if (result === "unreachable") {
      entry.unreachable = true;
      show(entry);
      return null;
    }
    discard(entry.tabId);
    return { name: path.basename(file), reason: result };
  }

  async function ask(entry: Held, root: (of: string) => Promise<boolean>) {
    const file = fileOf(entry);
    if (!file) return null;
    // why: a stat of a lost share holds one of the few file threads until it ends, so a retry waits on the same one
    const looking = entry.looking ?? look(file, root(rootOf(file)));
    entry.looking = looking;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), LOOK_LIMIT_MS); });
    const first = await Promise.race([looking, late]);
    clearTimeout(timer);
    if (first !== "late") {
      entry.looking = null;
      return apply(entry, first);
    }
    apply(entry, "unreachable");
    void looking.then((result) => {
      if (entry.looking !== looking) return;
      entry.looking = null;
      if (result === "ok") apply(entry, result);
    });
    return null;
  }

  function report(skipped: ({ name: string; reason: "missing" | "unreadable" } | null)[]): void {
    const named = skipped.filter((s) => s !== null);
    if (!named.length) return;
    const w = [...windowsById.values()][0];
    const tab = w?.activeTabId ? tabs.get(w.activeTabId) : null;
    if (!tab) return;
    restoreNotice.set(tab.id, named);
    if (tab.ready) restoreNotice.deliver(tab);
  }

  function check(): Promise<void> {
    const roots = new Map<string, Promise<boolean>>();
    const root = (of: string) => roots.get(of) ?? roots.set(of, answers(of)).get(of) as Promise<boolean>;
    return Promise.all([...held.values()].map((entry) => ask(entry, root))).then(report);
  }

  function retry(entry: Held): void {
    entry.unreachable = false;
    show(entry);
    void ask(entry, answers).then((gone) => report([gone]));
  }

  function makePage(entry: Held): WebContentsView {
    const view = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } });
    view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    view.webContents.on("will-navigate", (event, url) => {
      event.preventDefault();
      if (url.startsWith(RETRY_URL) && held.get(entry.tabId) === entry) retry(entry);
    });
    entry.view = view;
    show(entry);
    return view;
  }

  function cover(tab: DesktopMainTab, w: DesktopMainWindow, active: boolean, bounds: Rectangle): boolean {
    const entry = held.get(tab.id);
    if (!entry) return false;
    if (!entry.view && active) {
      makePage(entry);
      entry.host = null;
    }
    if (!entry.view) return true;
    if (entry.host !== w.win) {
      try { entry.host?.contentView.removeChildView(entry.view); } catch { }
      w.win.contentView.addChildView(entry.view);
      entry.host = w.win;
    }
    if (active) entry.view.setBounds(bounds);
    entry.view.setVisible(active);
    return true;
  }

  return { hold, check, cover, drop };
}

export type { createUnreachableTabs, driveAnswersInTime };

module.exports = { createUnreachableTabs, driveAnswersInTime };
