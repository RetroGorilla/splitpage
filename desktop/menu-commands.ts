"use strict";

import type { WebContents } from "electron";
import type { DesktopMainTab } from "./main-types.d.ts";

const WITHOUT_A_SCRIPT: ReadonlySet<string> = new Set([
  "open", "paste", "gdoc-import", "settings", "help", "tour", "setup", "tagging-help", "about"
]);

interface MenuCommandsDependencies {
  shownTab: () => DesktopMainTab | null | undefined;
  openBlankTab: (windowId: string) => DesktopMainTab | null;
  keepAwake: (contents: WebContents) => void;
}

function createMenuCommands({ shownTab, openBlankTab, keepAwake }: MenuCommandsDependencies) {
  const waiting = new WeakMap<DesktopMainTab, string>();

  function pageOf(tab: DesktopMainTab | null | undefined): WebContents | null {
    return tab?.view && !tab.view.webContents.isDestroyed() ? tab.view.webContents : null;
  }

  function sendTo(contents: WebContents, command: string): void {
    keepAwake(contents);
    contents.send("splitpage:menu-command", command);
  }

  function send(command: string): void {
    const tab = shownTab();
    const contents = pageOf(tab);
    if (contents) { sendTo(contents, command); return; }
    // why: a tab whose drive is away has no page to answer the menu, and the window must not look dead meanwhile
    if (!tab || tab.view || !WITHOUT_A_SCRIPT.has(command)) return;
    const fresh = openBlankTab(tab.windowId);
    if (fresh) waiting.set(fresh, command);
  }

  function deliver(tab: DesktopMainTab): void {
    const command = waiting.get(tab);
    const contents = pageOf(tab);
    if (!command || !contents) return;
    waiting.delete(tab);
    sendTo(contents, command);
  }

  // why: the undo and redo roles run Chromium's own command, which does nothing while its stack is empty, and script
  // edits are never on that stack. The same keys reach every undo route the page has, including text boxes.
  function pressShortcut(keyCode: string): void {
    const contents = pageOf(shownTab());
    if (!contents) return;
    contents.sendInputEvent({ type: "keyDown", keyCode, modifiers: ["control"] });
    contents.sendInputEvent({ type: "keyUp", keyCode, modifiers: ["control"] });
  }

  return { send, deliver, pressShortcut };
}

export type { createMenuCommands };

module.exports = { createMenuCommands };
