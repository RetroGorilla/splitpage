import { updateControls } from "./update.ts";
import type { ActionDefinition } from "../../application/actions.ts";
import { startScreenAction } from "../../features/newtab/actions.ts";
import { startNewTab as mountNewTab } from "../../features/newtab/newtab.ts";
import type { NewTabMount, NewTabPorts } from "../../features/newtab/ports.ts";
import { owned } from "../../features/routing/owned.ts";
import { presence } from "./ports/desktop-presence.ts";
import { makeDesktopHandle } from "../../adapters/desktop/desktop-handle.ts";
import { actions } from "./ports/actions.ts";
import { collaboration } from "./ports/collaboration.ts";
import { documentReader } from "./ports/document.ts";
import { launch, recents } from "./ports/desktop.ts";
import { notices } from "./ports/effects.ts";
import { lastFile } from "./ports/files.ts";
import { ids } from "./ports/identity.ts";
import { place } from "./ports/location.ts";
import { preferenceValues } from "./ports/preferences.ts";
import { resetProductionPanel } from "./ports/production.ts";
import { confirmation } from "./ports/saving.ts";
import { draftResume, seedCheck, startup } from "./ports/startup.ts";
import { text } from "./ports/text.ts";
import { opening, openingActivity, transitions } from "./ports/transitions.ts";
import { migrateRows } from "../document-ports.ts";
import { documentIdentity } from "./ports/document-identity-controls.ts";
import { importControls } from "./imports.ts";
import { localFilesOwner } from "./local-files.ts";
import { STARTERS, starterById } from "../../starters/index.ts";
import { screen } from "./ports/screen.ts";
import { documentEntry } from "./ports/document-entry.ts";
import { closeWorkspace } from "./ports/workspace.ts";

import { JOIN_SCRIPT_COMMAND } from "../../features/collaboration/actions.ts";
import { accountScripts } from "./ports/account-scripts.ts";
import { browserScriptsOnThisDevice, openBrowserSharedScript } from "./ports/shared-scripts.ts";

declare const SPLITPAGE_COLLAB_UI: boolean | undefined;

const joinItem = typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI
  ? () => presence.running() ? JOIN_SCRIPT_COMMAND : undefined : () => undefined;

const newTab = owned<NewTabMount>();

export function mountNewTabFeature(): NewTabMount {
  return newTab.replace(() => {
    const ports: NewTabPorts = {
      entry: documentEntry,
      openingActivity,
      screen,
      collaboration,
      document: documentReader,
      place,
      desktop: presence.running,
      recents,
      ...(typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI && !presence.running() && {
        browserSharedScripts: {
          heading: "Shared scripts on this device",
          storageNotice: "Your browser can clear local copies. To reopen one, you need to be able to load this app.",
          list: browserScriptsOnThisDevice,
          open: openBrowserSharedScript
        }
      }),
      ...(typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI && { accountScripts }),
      launch,
      lastFile,
      seedCheck,
      draftResume,
      startup,
      transitions,
      opening,
      text,
      notices,
      actions,
      preferences: preferenceValues,
      saving: confirmation,
      resetProductionPanel: () => {
        closeWorkspace();
        resetProductionPanel();
      },
      ids,
      prepareDocument: (raw) => migrateRows(raw),
      syncIdentity: () => { documentIdentity.syncDocIdentity(); },
      importText: (options) => { importControls()?.openImportModal(options); },
      confirm: message => window.confirm(message),
      joinItem: joinItem(),
      openFile: () => localFilesOwner().openLocalFile(),
      openDroppedFile: (file) => localFilesOwner().openDroppedFile(file),
      desktopDownload: { url: () => updateControls()?.desktopAppUrl() ?? "", offered: () => updateControls()?.desktopAppOffered() ?? false },
      starters: STARTERS,
      findStarter: (id) => starterById(id),
      recentHandle: (entry) => makeDesktopHandle(entry)
    };
    return mountNewTab(ports);
  });
}

export const stopNewTabFeature = newTab.stop;

export function newTabActions(): ActionDefinition[] {
  return [startScreenAction(newTab.owner, { screen, desktop: presence.running })];
}

export function newTabControls(): NewTabMount | null {
  return newTab.owner();
}
