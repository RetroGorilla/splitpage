"use strict";

import type { MenuItemConstructorOptions } from "electron";

interface ViewMenuDependencies {
  send: (command: string) => void;
  packaged: boolean;
}

function viewMenuTemplate({ send, packaged }: ViewMenuDependencies): MenuItemConstructorOptions {
  return {
    label: "View",
    submenu: [
      { label: "Production", accelerator: "CmdOrCtrl+Alt+P", click: () => send("toggle-production") },
      { label: "Gear", click: () => send("toggle-gear") },
      { label: "Comments", accelerator: "CmdOrCtrl+Alt+C", click: () => send("toggle-comments") },
      { label: "Write", click: () => send("write") },
      { label: "Present", click: () => send("present") },
      { label: "Present in browser…", accelerator: "CmdOrCtrl+Shift+P", click: () => send("prompter-open-in-browser") },
      { type: "separator" },
      { label: "Hide filmed beats", accelerator: "CmdOrCtrl+Alt+H", click: () => send("toggle-hide-shot") },
      { label: "Show or minimise rundown", click: () => send("toggle-rundown-min") },
      { label: "Compact beats", click: () => send("toggle-compact-beats") },
      { type: "separator" },
      ...(packaged ? [] : [
        { role: "reload" as const },
        { role: "toggleDevTools" as const },
        { type: "separator" as const }
      ]),
      { label: "Actual Size", accelerator: "CmdOrCtrl+0", registerAccelerator: false, click: () => send("script-zoom-reset") },
      { label: "Zoom In", accelerator: "CmdOrCtrl+Plus", registerAccelerator: false, click: () => send("script-zoom-in") },
      { label: "Zoom Out", accelerator: "CmdOrCtrl+-", registerAccelerator: false, click: () => send("script-zoom-out") },
      { type: "separator" },
      { role: "togglefullscreen" }
    ]
  };
}

export type { viewMenuTemplate };

module.exports = { viewMenuTemplate };
