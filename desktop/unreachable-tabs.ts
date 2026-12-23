"use strict";

import type { BrowserWindow, Rectangle, WebContentsView } from "electron";
import type { DesktopNativeFsPromises, DesktopNativePath } from "./native-inputs.d.ts";
import type { DesktopMainTab, DesktopMainWindow, DesktopLookupMap } from "./main-types.d.ts";
import type { createRestoreNotice } from "./restore-notice.ts";
import type { FileKeys, pathKey as FilePathKey } from "./file-service.ts";

const path: DesktopNativePath = require("node:path");
const fsp: DesktopNativeFsPromises = require("node:fs/promises");
const { pathKey }: { pathKey: typeof FilePathKey } = require("./file-service.ts");

const LOOK_LIMIT_MS = 2000;
const RETRY_URL = "splitpage-retry:";

type Look = "ok" | "missing" | "unreadable" | "unreachable";

interface UnreachableDependencies {
  WebContentsView: typeof WebContentsView;
  tabs: DesktopLookupMap<string, DesktopMainTab>;
  windowsById: DesktopLookupMap<string, DesktopMainWindow>;
  fileKeys: Pick<FileKeys, "reached" | "known">;
  tabOnFile: (absPath: string, exceptTabId?: string) => DesktopMainTab | undefined;
  unindexTabSource: (tab: DesktopMainTab) => void;
  hasDraft: (tabId: string) => boolean;
  persistShellState: () => void;
  noteRecent: (absPath: string, title: string) => void;
  restoreNotice: Pick<ReturnType<typeof createRestoreNotice>, "set" | "deliver">;
  openView: (tab: DesktopMainTab, w: DesktopMainWindow) => void;
  layoutWindow: (windowId: string) => void;
  activateTab: (tabId: string) => void;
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

const asking = new Map<string, Promise<boolean>>();

// why: a stat of a lost share holds one of the few file threads until it ends, so all who ask about a drive share one
function driveAnswers(absPath: string): Promise<boolean> {
  const root = rootOf(absPath);
  const key = pathKey(root);
  const asked = asking.get(key) ?? fsp.stat(root)
    .then(() => true, (error) => ["EACCES", "EPERM"].includes(codeOf(error)))
    .finally(() => { asking.delete(key); });
  asking.set(key, asked);
  return asked;
}

// why: only a file whose drive answers and says it has no such file is gone; every other silence keeps the tab
async function look(absPath: string): Promise<Look> {
  if (!await driveAnswers(absPath)) return "unreachable";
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
  WebContentsView, tabs, windowsById, fileKeys, tabOnFile, unindexTabSource, hasDraft, persistShellState, noteRecent,
  restoreNotice, openView, layoutWindow, activateTab, createTab, destroyTabView
}: UnreachableDependencies) {
  const held = new Map<string, Held>();
  let checking: Promise<void> | null = null;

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
    if (w.activeTabId !== tab.id) {
      if (entry.eager && !tab.view) openView(tab, w);
      layoutWindow(w.id);
    } else if (!entry.unreachable || w.win.isFocused()) activateTab(tab.id);
    else layoutWindow(w.id);
  }

  function keepsDraft(tabId: string): boolean {
    try { return hasDraft(tabId); } catch { return true; }
  }

  function openElsewhere(file: string, tabId: string): DesktopMainTab | undefined {
    const keys = fileKeys.known(file);
    const claimed = tabOnFile(file, tabId);
    return [...tabs.values()].find((tab) => tab.id !== tabId && !held.has(tab.id) && (tab === claimed ||
      tab.source.kind === "file" && fileKeys.known(tab.source.absPath).some((key) => keys.includes(key))));
  }

  function reached(entry: Held, file: string): void {
    fileKeys.reached(file);
    const tab = tabs.get(entry.tabId);
    if (!tab) return;
    // why: until now nobody could match this spelling, and one file in two tabs would let them save over each other
    const twin = openElsewhere(file, tab.id);
    if (twin && !keepsDraft(tab.id)) {
      const shown = windowsById.get(tab.windowId)?.activeTabId === tab.id;
      discard(tab.id);
      if (shown && twin.windowId === tab.windowId) activateTab(twin.id);
      return;
    }
    if (twin) {
      unindexTabSource(tab);
      tab.source = { kind: "blank" };
      tab.pendingPayload = null;
      persistShellState();
    } else if (!entry.eager) noteRecent(file, tab.title);
    release(entry);
  }

  // why: this is for a file a stat has just reached, so its tab need not ask the drive again
  function open(tab: DesktopMainTab | undefined): DesktopMainTab | undefined {
    const entry = tab && held.get(tab.id);
    const file = entry && fileOf(entry);
    if (!entry || !file) return tab;
    entry.unreachable = false;
    reached(entry, file);
    return tabOnFile(file);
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
      reached(entry, file);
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

  async function ask(entry: Held) {
    const file = fileOf(entry);
    if (!file) return null;
    // why: two tabs saved on one path share one answer, so the earlier of them is always the one that stays
    const same = [...held.values()].find((other) => other.looking && pathKey(fileOf(other)) === pathKey(file));
    const looking = entry.looking ?? same?.looking ?? look(file);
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
    const shown = [...windowsById.values()].map((w) => tabs.get(w.activeTabId)).filter((tab) => !!tab);
    const tab = shown.find((each) => each.view) ?? shown[0];
    if (!tab) return;
    restoreNotice.set(tab.id, named);
    if (tab.ready) restoreNotice.deliver(tab);
  }

  function check(): Promise<void> {
    if (!held.size) return Promise.resolve();
    checking = Promise.all([...held.values()].map(ask)).then(report)
      .finally(() => { checking = null; });
    return checking;
  }

  function afterCheck(run: () => void): void {
    if (checking) void checking.then(run, run);
    else run();
  }

  function retry(entry: Held): void {
    entry.unreachable = false;
    show(entry);
    void ask(entry).then((gone) => report([gone]));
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

  return { hold, check, afterCheck, cover, open, drop };
}

export type { createUnreachableTabs, driveAnswers };

module.exports = { createUnreachableTabs, driveAnswers };
