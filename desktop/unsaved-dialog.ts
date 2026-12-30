"use strict";

import type { createDraftStore } from "./drafts.ts";

import type { MessageBoxSyncOptions } from "electron";
import type { DesktopMainTab } from "./main-types.d.ts";

type UnsavedDecision = "discard" | "cancel" | "review";
interface UnsavedDialogSpec {
  options: MessageBoxSyncOptions;
  decisions: UnsavedDecision[];
}

function unsavedTitles(list: Pick<DesktopMainTab, "id" | "title">[], draftsList: ReturnType<typeof createDraftStore>["list"]) {
  let listing: ReturnType<typeof draftsList> | null = null;
  return list.map((tab) => {
    if (tab.title) return tab.title;
    if (!listing) listing = draftsList();
    const found = listing.find((d) => d.tabId === tab.id);
    return (found && found.title) || "Untitled";
  });
}

function unsavedDialogFor(count: number, verb: string, titles: string[], silent = 0): UnsavedDialogSpec {
  const lost = silent ? "any unsaved changes will be lost." : count === 1 ? "your changes will be lost." : "these changes will be lost.";
  if (count === 1) {
    return {
      options: {
        type: "warning",
        buttons: ["Leave without saving", "Stay"],
        defaultId: 1,
        cancelId: 1,
        title: "Splitpage",
        message: silent ? "This script is not responding and may have unsaved changes" : "You have unsaved changes",
        detail: (verb === "Close tab" ? "If you close this tab now, " : "If you leave now, ") + lost
      },
      decisions: ["discard", "cancel"]
    };
  }

  const message = silent === count ? `${count} documents are not responding and may have unsaved changes`
    : `You ${silent ? "may " : ""}have unsaved changes in ${count} documents`;
  const leaveLabel = verb === "Quit" ? "Quit without saving" : "Close without saving";
  return {
    options: {
      type: "warning",
      buttons: ["Review", leaveLabel, "Cancel"],
      defaultId: 0,
      cancelId: 2,
      title: "Splitpage",
      message,
      detail: titles.map((t) => "• " + t).join("\n") + "\n\nIf you continue, " + lost
    },
    decisions: ["review", "discard", "cancel"]
  };
}

function decisionFor(dialogSpec: UnsavedDialogSpec, choice: number) {
  return dialogSpec.decisions[choice] || "cancel";
}

function stillCopyingDialog(): MessageBoxSyncOptions {
  return {
    type: "warning",
    buttons: ["Wait", "Quit anyway"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: "Splitpage",
    message: "Splitpage is still copying files.",
    detail: "Wait finishes the copies, then quits. Quit anyway stops copying. Completed copies stay; some files may not open from the saved script."
  };
}

export type { unsavedTitles, unsavedDialogFor, decisionFor, stillCopyingDialog };

module.exports = { unsavedTitles, unsavedDialogFor, decisionFor, stillCopyingDialog };
