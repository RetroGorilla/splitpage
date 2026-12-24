import type { ActionDefinition } from "../../application/actions.ts";
import { createBundle } from "./gallery.ts";
import { currentHome } from "./location-owner.ts";
import { presence } from "./ports/desktop-presence.ts";
import { makeDesktopHandle } from "../../adapters/desktop/desktop-handle.ts";
import { autosaveActions as autosaveDefinitions, fileMenuActions as definitions } from "../../features/file-menu/actions.ts";
import { startFileMenu as mountFileMenuDropdown } from "../../features/file-menu/file-menu.ts";
import type { FileMenuDropdownMount, FileMenuDropdownPorts } from "../../features/file-menu/ports.ts";
import { autoSavePolicy, canQueueSave, openBoxes, saveDoc, savesStarted, toggleAutoSave } from "./save-owners.ts";
import { documentReader } from "./ports/document.ts";
import { collaboration } from "./ports/collaboration.ts";
import { recents } from "./ports/desktop.ts";
import { lateNotices, notices } from "./ports/effects.ts";
import { capabilities } from "./ports/capabilities.ts";
import { ids } from "./ports/identity.ts";
import { place } from "./ports/location.ts";
import { panelControl } from "./ports/panels.ts";
import { preferenceValues } from "./ports/preferences.ts";
import { resetProductionPanel } from "./ports/production.ts";
import { confirmation, saves } from "./ports/saving.ts";
import { screen } from "./ports/screen.ts";
import { opening, openingActivity, transitions } from "./ports/transitions.ts";
import { fileMenu } from "./file-menu-controls.ts";
import { migrateRows } from "../document-ports.ts";
import { documentIdentity } from "./ports/document-identity-controls.ts";
import { importControls } from "./imports.ts";
import { localFileMenuControls, localFilesOwner } from "./local-files.ts";
import { LONG_DEMO } from "../../starters/index.ts";
import { finishShotLine } from "./finish-shot-line.ts";
import { documentEntry } from "./ports/document-entry.ts";
import { collaborationMenuItems } from "./collaboration.ts";
import { sharedFileCopy } from "./shared-file-copy.ts";

declare const SPLITPAGE_COLLAB_UI: boolean | undefined;

const sharedCopy = typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI
  ? () => collaboration.snapshot().active ? () => localFileMenuControls().exportAs("splitpage") : undefined
  : undefined;

export function mountFileMenuDropdownFeature(): FileMenuDropdownMount {
  return fileMenu.replace(() => {
    const ports: FileMenuDropdownPorts = {
      entry: documentEntry,
      openingActivity,
      document: documentReader,
      place,
      desktop: presence.running,
      recents,
      recentHandle: (entry) => makeDesktopHandle(entry),
      opening,
      transitions,
      notices: lateNotices,
      saves,
      openBoxes,
      saving: confirmation,
      preferences: preferenceValues,
      panels: panelControl,
      finishShotLine: () => { finishShotLine(true); },
      resetProductionPanel,
      ids,
      prepareDocument: (raw) => migrateRows(raw),
      syncIdentity: () => { documentIdentity.syncDocIdentity(); },
      longDemo: LONG_DEMO,
      collaboration,
      ...(typeof SPLITPAGE_COLLAB_UI !== "undefined" && SPLITPAGE_COLLAB_UI && { sharedFileCopy }),
      collaborationItems: collaborationMenuItems()
    };
    return mountFileMenuDropdown(ports);
  });
}

export const stopFileMenuDropdownFeature = fileMenu.stop;

export function fileMenuActions(): ActionDefinition[] {
  return definitions(fileMenu.owner, {
    capability: capabilities,
    notices,
    createBundle,
    canCreateBundle: () => presence.running() && currentHome().kind === "file" && !!currentHome().handle,
    screen,
    desktop: presence.running,
    saves,
    canQueueSave,
    save: (options) => saveDoc(options),
    openBoxes,
    sharedCopy,
    openFile: () => localFilesOwner().openLocalFile(),
    openImport: () => { importControls()?.openImportModal(); }
  });
}

export function autosaveActions(): ActionDefinition[] {
  return autosaveDefinitions({
    capability: capabilities,
    notices,
    screen,
    autosave: { on: () => savesStarted() && autoSavePolicy().enabled(), toggle: () => { toggleAutoSave(); } }
  });
}
