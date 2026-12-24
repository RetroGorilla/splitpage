"use strict";

import type { BrowserWindow, MessageBoxOptions } from "electron";
import type * as FileService from "./file-service.ts";

const REFUSED_FILE_REASONS: Readonly<Record<FileService.RefusedLaunchFile["reason"], string>> = {
  missing: "isn't there any more — it may have been moved or deleted",
  unsupported: "isn't a file type Splitpage opens",
  unreachable: "cannot be reached — the drive or network it is on may be offline"
};

interface RefusedFilesDependencies {
  dialog: {
    showMessageBox: {
      (options: MessageBoxOptions): Promise<unknown>;
      (parent: BrowserWindow, options: MessageBoxOptions): Promise<unknown>;
    };
  };
  testMode: boolean;
  restored: () => boolean;
  queued: FileService.RefusedLaunchFile[];
  parentWindow: () => BrowserWindow | undefined;
}

function createRefusedFilesNotice({ dialog, testMode, restored, queued, parentWindow }: RefusedFilesDependencies) {
  return function noticeRefusedFiles(refused: FileService.RefusedLaunchFile[]): void {
    if (!refused.length) return;
    if (!restored()) {
      queued.push(...refused);
      return;
    }
    const [only] = refused;
    const options: MessageBoxOptions = {
      type: "warning", title: "Splitpage", buttons: ["OK"], noLink: true,
      message: "Could not open " + (refused.length === 1 && only ? only.name : refused.length + " files") + ".",
      detail: refused.map(({ name, reason }) => name + " " + REFUSED_FILE_REASONS[reason] + ".").join("\n")
    };
    const win = parentWindow();
    if (!win || win.isDestroyed()) {
      dialog.showMessageBox(options).catch(() => {});
      return;
    }
    const open = (): void => {
      if (!win.isDestroyed()) dialog.showMessageBox(win, options).catch(() => {});
    };
    // why: a box modal to a window that is not shown yet appears alone and disables that window while it loads
    if (testMode || win.isVisible()) open();
    else win.once("show", open);
  };
}

export type { createRefusedFilesNotice };

module.exports = { createRefusedFilesNotice };
