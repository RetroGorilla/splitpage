"use strict";

import type { BrowserWindow, Rectangle, WebContentsView } from "electron";

const ACTION_URL = "splitpage-retry:";

// why: a data page cannot load the app's stylesheet, so its colours and button are repeated here from src/styles
const STYLE = ":root{color-scheme:light dark;--bg:#F1F0ED;--text:#171613;--surface:#FCFCFA;--border:#DCDAD4;"
  + "--faint:#64635E;--focus:#2863AB}@media (prefers-color-scheme:dark){:root{--bg:#0F0E0C;--text:#ECEBE7;"
  + "--surface:#171614;--border:#2E2E2B;--faint:#94928D;--focus:#80BDFB}}"
  + "body,a{font:450 14px/1.43 Chivo,\"Helvetica Neue\",\"Segoe UI\",sans-serif}"
  + "body{display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;margin:0;"
  + "text-align:center;background:var(--bg);color:var(--text)}"
  + "a{font-weight:500;border:1px solid var(--border);border-radius:6px;background:var(--surface);color:inherit;"
  + "padding:9px 14px;text-decoration:none}a:hover{border-color:var(--faint)}"
  + "a:focus-visible{outline:2px solid var(--focus);outline-offset:2px}";

interface NoticePageDependencies {
  WebContentsView: typeof WebContentsView;
  background: () => string;
}

// why: a title cut in the middle of an emoji holds half a character, which encodeURIComponent refuses
const escaped = (text: string) => text.replace(/\p{Surrogate}/gu, "\uFFFD").replace(/[&<>"]/g, (c) => "&#" + c.charCodeAt(0) + ";");

function noticeUrl(lines: string[], action?: string): string {
  return "data:text/html;charset=utf-8," + encodeURIComponent("<!doctype html><meta name=\"color-scheme\" content=\"light dark\">"
    + "<style>" + STYLE + "</style><p>" + lines.map(escaped).join("<br>") + "</p>"
    + (action ? "<a href=\"" + ACTION_URL + "\">" + escaped(action) + "</a>" : ""));
}

function createNoticePage({ WebContentsView, background }: NoticePageDependencies, onAction: () => void) {
  const view = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } });
  view.setBackgroundColor(background());
  view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  view.webContents.on("will-navigate", (event, url) => {
    event.preventDefault();
    if (url.startsWith(ACTION_URL)) onAction();
  });
  let host: BrowserWindow | null = null;

  function show(lines: string[], action?: string): void {
    view.webContents.loadURL(noticeUrl(lines, action))?.catch?.(() => {});
  }

  function place(win: BrowserWindow, active: boolean, bounds: Rectangle): void {
    if (host !== win) {
      try { host?.contentView.removeChildView(view); } catch { }
      win.contentView.addChildView(view);
      host = win;
    }
    if (active) view.setBounds(bounds);
    view.setVisible(active);
  }

  function close(): void {
    try { host?.contentView.removeChildView(view); } catch { }
    try { if (!view.webContents.isDestroyed()) view.webContents.close(); } catch { }
  }

  return { view, show, place, close };
}

export type { createNoticePage, NoticePageDependencies };

module.exports = { createNoticePage };
